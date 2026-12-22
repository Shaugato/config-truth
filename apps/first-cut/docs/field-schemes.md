# Field schemes: research notes (20 Dec 2026)

Status: this file records the research behind how Config Truth handles sites on Jira's field-schemes model, and the
design that followed from it. It is kept as a record. [The technical README](../README.md) describes what the app
does now; where the two differ, the README is right.

Everything below was checked against Jira's OpenAPI spec, Atlassian's own pages, and
read-only GETs on the test site (the test site). The probes
sent only GETs, plus POST to `search/jql` and `search/approximate-count`.

How claims are marked:

- **[D]** documented by Atlassian: the OpenAPI spec, a support page, or an Atlassian staff post. The source is cited.
- **[O]** observed on the test site on 20 Dec 2026. The probe is quoted. Responses are trimmed and `avatarUrls`/`links` are cut.
- **[I]** inferred from [D] and [O]. The reasoning is given.
- **[U]** unknown. Nothing the app can read settles it, and these notes say how the app stays honest about it.
- **[E*n*]** settled by a controlled write on throwaway objects on the test site, 20 Dec 2026, recorded in
  `docs/jira-behaviour-evidence.md` section E*n*. Where an [E] mark sits next to a former [U] or [I], the [E] result
  stands.

Test-site state used below: projects APPS=10036, PAPI=10037, PDASH=10038, ITS=10039. The demo seed script (`scripts/seed-demo.ts`) finished during the
research. After it ran, APPS uses field scheme 36 "Quillbrook Apps field scheme" (a clone of 1), with Severity
`customfield_10114` required. Severity, Customer impact, Affected service, Effort points and Root cause were removed from
scheme 1, so PAPI and PDASH no longer have them. Target release date `customfield_10118` stays in scheme 1. ITS uses
scheme 35.

---

## 1. How to tell which model a site uses

### 1.1 The test

`GET /rest/api/3/config/fieldschemes?maxResults=1` (send header `X-ExperimentalApi: opt-in`):

| Answer | Meaning | Evidence |
|---|---|---|
| 200 with `values[]` | the site uses the field-schemes model | [D] OpenAPI `getFieldAssociationSchemes`, 200 "Pagianted list of field association schemes"; [O] the test site 200, `total: 4` (5 after seeding) |
| 404 | the feature is off, so the site uses field configurations | [D] the OpenAPI response 404 says "Returned if the feature flag is disabled." on `/config/fieldschemes`, `/config/fieldschemes/projects` and `/config/fieldschemes/{id}/fields`. [U] Not observed: the test site is the only site probed, and it uses field schemes. |
| 401 / 403 | the app is not permitted, so the model is unknown | [D] OpenAPI. The app's scope `manage:jira-configuration` is the "Current" OAuth scope these endpoints list, so `manifest.yml` needs no change. |

A second sign, which the app does not need to check: on a field-schemes site, `POST /rest/api/3/fieldconfiguration`
answers 400 "Cannot create a new field configuration. Please use Field Scheme intead." ([O];
POST is outside this research's read-only rule, so it was not re-run). Every legacy field-configuration operation is
marked deprecated in the OpenAPI spec, with the text "Deprecated, use Field schemes which supports field association
schemes." ([D], all 15 operations under `/fieldconfiguration*` and `/fieldconfigurationscheme*`).

[O] On the test site the GETs also answered 200 without the opt-in header: `/config/fieldschemes`, and
`/projects/fields?projectId=10036&workTypeId=10015&fieldId=customfield_10114` →
`{"values":[{"fieldId":"customfield_10114","projectId":10036,"workTypeId":10015,"isRequired":true}]}`. The app should
still always send the header. Every one of these operations is `x-experimental` [D], and the demo seed script's writes are
refused without the header (`scripts/seed-demo.ts`).

[D] Model is per site. A third-party write-up says conversion "runs automatically in each site's maintenance window"
(dev.to, "Jira field schemes replaced field configuration schemes", citing Atlassian's GA post of 10 June 2026 and Carol
Low's FAQ comment of 20 Oct 2026). Atlassian's own RFC-103 reply says "Old APIs will continue to work for projects that
haven't switched" (MikhailBogdanov, 25 Aug 2025,
https://community.developer.atlassian.com/t/rfc-103-jira-field-configuration-overhaul-admin-experience-and-api-changes/94205).
**Rule for the app:** decide the model per site with the test above. Then check that every live project has a
field-scheme row. A project without one gets a warning (section 4.2).

### 1.2 Do the legacy reads still answer on a field-schemes site, and do they govern anything?

[O] They all answer 200 on the test site, but the data is stale and does not govern the site:

| Legacy GET on the test site | Answer | Why it is wrong |
|---|---|---|
| `/rest/api/3/fieldconfiguration` | 200, 4 configurations: 10000 "Default Field Configuration", 10001 (CTSIT), 10002 (CTSLAB), 10034 (ITS) | No configuration exists for scheme 36, which the demo seed script created through the field-schemes API. The list did not change after seeding. |
| `/rest/api/3/fieldconfiguration/10000/fields` | 200, `total: 84` | It does not list Severity or the other Quillbrook fields 10114 to 10119 at all. It has no required custom field, even though `/config/fieldschemes/36/...` says Severity is required in APPS. It lists `customfield_10120`/`10121`, which are newer. Scheme 1 has 104 items. |
| `/rest/api/3/fieldconfigurationscheme` | 200, 3 schemes (10000 CTSIT, 10001 CTSLAB, 10033 ITS) | no Quillbrook scheme |
| `/rest/api/3/fieldconfigurationscheme/mapping` | 200, 3 rows `{"fieldConfigurationSchemeId":"10033","issueTypeId":"default","fieldConfigurationId":"10034"}` … | |
| `/rest/api/3/fieldconfigurationscheme/project?projectId=10036&projectId=10037&projectId=10038&projectId=10039` | 200, `{"total":0,"values":[]}` | **No project has a scheme.** The current `fieldConfigs` stage would therefore put every project under its synthetic `default` scheme, which maps to configuration 10000. It would then report that "hiding in Default Field Configuration" reaches APPS and ITS, and that Severity is required nowhere. That is false. |

A third-party test of a converted production site found the same: "Reads: the old endpoints still return HTTP 200, but
with stale data". On that site the old scheme lookup "returned empty results for all 70 spaces tested", and legacy
update calls returned 404 (dev.to, above; it cites Atlassian's Migration Guide for API Users).

**Conclusion [O + D]:** on a field-schemes site the legacy reads describe nothing that Jira enforces. The `fieldConfigs`
stage must not read them there (section 4.4).

---

## 2. What to crawl: endpoints, paging and shapes

Every endpoint below is [D] OpenAPI `x-experimental`, with permission "Administer Jira" and scope
`manage:jira-configuration`, and was [O] run on the test site.

### 2.1 All field schemes: `GET /rest/api/3/config/fieldschemes`

- Query [D]: `startAt` (default 0), `maxResults` (default 50, **max 100**), `projectId[]` (filter), `query` (matches
  name or description).
- Schema [D] `PageBean2GetFieldAssociationSchemeResponse` {`isLast`, `maxResults`, `nextPage`, `self`, `startAt`,
  `total`, `values[]`}. Each item is `GetFieldAssociationSchemeResponse` {`id` int64, `name`, `description`,
  `isDefault`, `fieldsCount` int64, `links{associations,projects}`, `matchedFilters{projectIds,query}`}.
- [O] `maxResults=101` → 400 `"maxResults must not exceed 100."`. `startAt=100` past the end → 200 `values: []`,
  `isLast: true`.
- [O] Trimmed response:

```json
{"maxResults":50,"startAt":0,"total":5,"isLast":true,"values":[
 {"id":1,"name":"Default Field Scheme","isDefault":true,"fieldsCount":83},
 {"id":2,"name":"Jira Service Management Field Configuration Scheme for Space CTSIT","description":"This Jira Service Management Field Configuration Scheme was generated for Space CTSIT","isDefault":false,"fieldsCount":51},
 {"id":3,"name":"Jira Service Management Field Configuration Scheme for Space CTSLAB","isDefault":false,"fieldsCount":50},
 {"id":35,"name":"Jira Service Management Field Configuration Scheme for Space ITS","isDefault":false,"fieldsCount":43},
 {"id":36,"name":"Quillbrook Apps field scheme","description":"Apps project fields; Severity is required here","isDefault":false,"fieldsCount":88}]}
```

- [O] **`fieldsCount` is not the length of the scheme's field list. Do not use it for paging or completeness.** For
  schemes 1, 2, 3 and 36 it equals the number of custom-field items, trashed fields included (scheme 1: 104 items, 83
  custom, `fieldsCount` 83). For scheme 35 it equals all items, system fields included (43 items, 24 custom,
  `fieldsCount` 43).
- [O] `GET /config/fieldschemes/{id}` → `GetFieldAssociationSchemeByIdResponse`. There **`id` is a string**
  (`{"id":"36",...}`), while the list gives a number. Normalise ids with `idStr`. An unknown id → 404
  `"The field scheme was not found."`.

### 2.2 Projects of each scheme, and the scheme of each project

**(a) Per scheme:** `GET /rest/api/3/config/fieldschemes/{id}/projects`. Query: `startAt`, `maxResults` (max 100),
`projectId[]`, `query`.
[D] Items are `FieldAssociationSchemeProjectSearchResult` {`id` string, `key`, `name`, `avatarUrls`, `deleted`}.
[O] Scheme 1 → 6 rows, and **trashed projects are included with `"deleted": true`**: M4S 10002, CTSSW 10000 and M4C
10001 are trashed but still listed, along with PDASH, PAPI (and APPS before seeding). Scheme 35 →
`[{"id":"10039","key":"ITS","deleted":false}]`. Scheme 36 →
`[{"id":"10036","name":"Quillbrook Apps","key":"APPS","deleted":false}]`.

**(b) Per batch of projects:** `GET /rest/api/3/config/fieldschemes/projects?projectId=…` (`projectId` is required).
[D] The description says "This will be a temporary API but useful when transitioning from the legacy field
configuration APIs". Items are `GetProjectsWithFieldSchemesResponse` {`projectId` int64, `schemeId` int64}.
[O] `?projectId=10036&projectId=10037&projectId=10038&projectId=10039` →
`[{"projectId":10036,"schemeId":36},{"projectId":10037,"schemeId":1},{"projectId":10038,"schemeId":1},{"projectId":10039,"schemeId":35}]`.
With no `projectId` → 400 `"The projectId has to be provided."`. An unknown project id is silently left out:
`projectId=10036&projectId=99999` → one row.

**Choice:** use (a) as the source, because it is not marked temporary. Drop rows with `deleted: true` and rows for
projects the `projects` stage did not record. The impact engine relies on (a) listing every project that is not
deleted: on a snapshot whose fieldSchemes stage finished and kept all its warnings, a project id a workflow lists that
the projects stage did not record and that no warning names is read as not live; one a warning names (live or
archived, and the app cannot see it) is not (README Verdict table, delete x workflows). Whether (a) lists a
team-managed project was not checked. (b) costs `ceil(P/50)` calls and is a cross-check only (section 4.2).
`GET /config/fieldschemes?projectId=10039` also works: it returns scheme 35 with
`"matchedFilters":{"projectIds":[10039]}`.

### 2.3 Fields of each scheme: `GET /rest/api/3/config/fieldschemes/{id}/fields`

- Query [D]: `startAt`, `maxResults` (default 50, **max 100**; [O] 101 → 400), `fieldId[]` (filter; "if empty then all
  fields belonging to a field association scheme will be returned").
- Schema [D] `PageBean2FieldAssociationSchemeFieldSearchResult`. Each item is `FieldAssociationSchemeFieldSearchResult`:
  - `fieldId`
  - `allowedOperations[]`
  - `parameters`: `SearchResultFieldParameters` {`description`, `isRequired`, `rendererType`}
  - `restrictedToWorkTypes[]` (string ids)
  - `workTypeParameters[]`: `SearchResultWorkTypeParameters` {`workTypeId` string, `description`, `isRequired`, `rendererType`}
- **The list already carries the parameters**, both scheme-wide and per work type. [O] Each item matched
  `GET …/fields/{fieldId}/parameters` exactly for `customfield_10114`, `10115`, `10067`, `10011` and `summary`.
- The list includes **system fields** (`summary`, `assignee`, `issuetype`, …; 21 of scheme 1's 109 items before
  seeding) **and trashed custom fields** (`customfield_10047` to `10066`, all `ct-seed-*` fields in the trash, listed
  with no `allowedOperations`) [O].
- [O] Items with `restrictedToWorkTypes` have **no `parameters` key**. They carry only `workTypeParameters`, one per
  allowed work type.
- [O] `allowedOperations` values seen: `ADD`, `REMOVE`, `CHANGE_REQUIRED`, `CHANGE_DESCRIPTION`,
  `CHANGE_RENDERER_TYPE`. 49 of scheme 1's custom fields are `["ADD"]` only. These are Jira- or product-managed (Team,
  forms counters, Epic Name, …), so Jira will not let an admin remove them or change whether they are required.
- [O] Trimmed responses:

```json
GET /config/fieldschemes/36/fields?fieldId=customfield_10114&…&fieldId=customfield_10119
{"total":6,"isLast":true,"values":[
 {"fieldId":"customfield_10114","allowedOperations":["ADD","REMOVE","CHANGE_REQUIRED","CHANGE_DESCRIPTION"],"parameters":{"isRequired":true,"rendererType":"jira-text-renderer"}},
 {"fieldId":"customfield_10116","allowedOperations":["ADD","REMOVE","CHANGE_REQUIRED","CHANGE_DESCRIPTION","CHANGE_RENDERER_TYPE"],"parameters":{"isRequired":false,"rendererType":"jira-text-renderer"}}, …]}

GET /config/fieldschemes/1/fields?fieldId=customfield_10067&fieldId=customfield_10011
{"total":2,"values":[
 {"fieldId":"customfield_10011","allowedOperations":["ADD"],"restrictedToWorkTypes":["10000"],"workTypeParameters":[{"workTypeId":"10000","isRequired":false,"description":"Provide a short name to identify this epic.","rendererType":"jira-text-renderer"}]},
 {"fieldId":"customfield_10067","allowedOperations":["ADD","REMOVE","CHANGE_REQUIRED","CHANGE_DESCRIPTION"],"restrictedToWorkTypes":["10000","10014"],"workTypeParameters":[{"workTypeId":"10000","isRequired":false,…},{"workTypeId":"10014","isRequired":false,…}]}]}

GET /config/fieldschemes/1/fields (trashed field)
{"fieldId":"customfield_10047","parameters":{"isRequired":false,"rendererType":"jira-text-renderer"}}

GET /config/fieldschemes/36/fields?maxResults=1
{"nextPage":".../fields?startAt=1&maxResults=1","maxResults":1,"startAt":0,"total":109,"isLast":false,"values":[{"fieldId":"assignee",…}]}
```

### 2.4 Per-field parameters: `GET /rest/api/3/config/fieldschemes/{id}/fields/{fieldId}/parameters`

- [D] Returns `GetFieldAssociationParametersResponse` {`fieldId` (required), `parameters`: `FieldAssociationParameters`
  {`isRequired` (required), `description`, `rendererType`}, `workTypeParameters[]`: `WorkTypeParameters`
  {`workTypeId` **int64** (required), `isRequired` (required), `description`, `rendererType`}}. No 404 is documented
  (only 200/400/401/403), but [O] a field that is not in the scheme → **404**
  `"Field with ID customfield_99999 is not associated with scheme ID 1"`. That is also what a field removed from a scheme
  returns ([O] Severity in scheme 1 after seeding).
- [O] `workTypeId` is a **number** here (`{"workTypeId":10000,…}`) and a **string** in the `/fields` list. Normalise both.
- [O] `…/1/fields/customfield_10067/parameters` → `{"fieldId":"customfield_10067","workTypeParameters":[{"workTypeId":10000,"isRequired":false,…},{"workTypeId":10014,…}]}`,
  the same content as the list item. A trashed field still answers 200.
- **The crawl never needs this endpoint**: section 2.3 shows the list carries the same data. Keep it only for an
  on-demand check of a single field.

### 2.5 The effective per-project view: `GET /rest/api/3/projects/fields`

- [D] `getProjectFields`, `x-experimental`, permission "Permission to access Jira". It needs `projectId[]` and
  `workTypeId[]`, and takes an optional `fieldId[]`. Items are `ProjectFieldBean` {`fieldId`, `projectId`,
  `workTypeId`, `isRequired`, `description`}. Only fields "available for the specified combination of projects and work
  types" are returned. RFC-104 (Leanne Won, 30 Jul 2025) proposed it as the non-admin way to ask which fields are
  required (https://community.developer.atlassian.com/t/rfc-104-new-field-scheme-model-apis-for-project-and-work-type-associations/94207).
- [O] `?projectId=10036&projectId=10039&workTypeId=10015&workTypeId=10049&workTypeId=10000&fieldId=customfield_10114&fieldId=customfield_10011&fieldId=customfield_10043` →
  Severity is `isRequired: true` for APPS Bug and APPS Epic, and `false` for ITS 10049. Epic Name 10011 appears only for
  APPS Epic 10000, which honours `restrictedToWorkTypes`. Story Points 10067 appears in PAPI only for work types 10000
  and 10014.
- [O] **Anomaly:** JSM's "Status pages" `customfield_10043` and "Incident manager" `customfield_10044` come back as
  available in ITS (work types 10012, 10049), and `GET /rest/api/3/field/search?type=custom&projectIds=10039` lists them
  too. Yet `GET /config/fieldschemes/35/fields?fieldId=customfield_10043&fieldId=customfield_10044` → `total: 0`. **For
  some product-managed fields, availability has a source outside the project's field scheme. [U] what that source is.**
  The app records this as a coverage line, not as a modelled fact (section 4.6).
- [I] The crawl now asks `field/search` per company-managed project about such fields, and names them in its warnings
  (README, fieldSchemes stage). The engine reads those warnings back (`src/impact/outside-schemes.ts`). A field named
  with its projects is available there on every work type. A field in no field scheme a project uses that Jira lists
  as available in some company-managed project, or one the warnings leave unsettled, has unknown availability in every
  company-managed project whose scheme leaves it out, and stays known to JQL (`SnapshotIndex.availabilityUnplaced`).
  Only a field the crawl says is available in no company-managed project gets the idle delete and rename verdicts.
- Cost: one row per project × work type × field, so it is not a crawl source (section 2.6). It is a good one-field live
  check.

### 2.6 Cost: 2,000 custom fields and 30 schemes

Variables: S = 30 schemes. Fᵢ = items in scheme i, which is its custom fields plus about 25 system fields plus any
trashed fields still listed. P = live projects. Pᵢ = projects of scheme i. Page size is 100 everywhere.

| Plan | Calls |
|---|---|
| **Proposed:** list + per scheme `/projects` + per scheme `/fields` | `1 + Σ ceil(Pᵢ/100) + Σ ceil(Fᵢ/100)`. Worst case, every scheme holds all 2,000 fields: `1 + 30 + 30×21 = 661`. Typical, about 400 fields per scheme: `1 + 30 + 30×5 = 181`. |
| Proposed list, plus one `/parameters` call per (scheme, field) | adds `Σ Fᵢ`, i.e. up to 60,000 calls. **Never do this:** the list already carries the parameters (section 2.3). |
| `/projects/fields` per project × work type | rows = P × W × Fᵢ. For 500 projects × 8 work types × 400 fields that is 1.6 M rows, about 16,000 calls. Rejected. |
| Work types (needed for per-work-type changes, section 4.2) | `GET /rest/api/3/issuetype` (1 call) + `GET /rest/api/3/issuetypescheme/project?projectId=…` (`ceil(P/50)` calls × pages) + `GET /rest/api/3/issuetypescheme/mapping` (`ceil(M/50)` calls). [O] All three answered 200 on the test site, e.g. `{"issueTypeScheme":{"id":"10243","name":"APPS: Kanban Issue Type Scheme",…},"projectIds":["10036"]}`. |
| Optional cross-check `/config/fieldschemes/projects` | `ceil(P/50)` |

At roughly 0.2 s a call, the worst case of about 700 calls fits well inside one 900 s consumer run. The stage still
checkpoints after each scheme. The legacy `fieldConfigs` stage did one `/fields` crawl per configuration, so the cost
is the same order.

---

## 3. What each change to custom field F does on a field-schemes site

Sources, used throughout section 3:

- [SUP-WHAT] "What are field schemes?" https://support.atlassian.com/jira-cloud-administration/docs/what-are-field-schemes/
- [SUP-EDIT] "Create or edit a field scheme" https://support.atlassian.com/jira-cloud-administration/docs/create-or-edit-a-field-scheme/
- [SUP-WT] "Change the way fields behave for different work types" https://support.atlassian.com/jira-cloud-administration/docs/change-the-way-fields-behave-for-different-work-types/
- [SUP-OPT] "Optimize fields per space" https://support.atlassian.com/jira-cloud-administration/docs/optimize-fields-in-your-project/
- [DEV-ASSOC] "Announcing project/fields association improvements for company-managed projects" (Atlassian, 2 May 2025, updated 14 May) https://community.developer.atlassian.com/t/announcing-project-fields-association-improvements-for-company-managed-projects/91653
- [RFC-103] and [RFC-104]: the developer-community RFCs linked above.
- [COMM] Atlassian Community posts "Announcing General Availability of Field Schemes" (ba-p/3246894), "FAQ & Reference
  Guide: Transitioning to the New Field Schemes" (ba-p/3197911) and "From Field Configurations to Field Schemes:
  Migration Guide for API Users" (ba-p/3245633). These pages render only through JavaScript and could not be fetched
  directly. What is attributed to them below comes from search-result summaries and from the dev.to write-up that
  quotes them, so it is treated as secondary.

What a field scheme is [D, SUP-WHAT]: field schemes "act as a map that connects your fields to specific work types".
They "control visibility (whether a field shows up at all for a specific work type or space)", while "Field contexts
control the content of those fields, such as default values" and "the specific options available in dropdown menus". A
field-schemes site has no separate "hide" setting: per [COMM], via secondary sources, instead of marking a field hidden
you do not associate it with the scheme, or you remove it with `DELETE /rest/api/3/config/fieldschemes/fields`. New
fields belong to no scheme: "When you create a new custom field, it is not automatically added to your field schemes.
You must manually add the field to the relevant schemes before it will appear in your spaces" [D, SUP-EDIT]. For API and
Forge-created fields this has applied since 1 January 2026 [D, DEV-ASSOC].

### 3.a Removing F from a field scheme S (the analogue of hide), or from some work types in S

Removing F from some work types is done with the "Available on" toggles [D, SUP-WT]. Through the API it is a `PUT
/config/fieldschemes/fields` with `restrictedToWorkTypes`, which per the `UpdateFieldAssociationsRequestItem` schema
"Replaces any existing work type associations for the field" [D].

In every row below, "projects of S" means the live projects using S, restricted to the work types removed.

| Area | Effect on projects of S | Status |
|---|---|---|
| Stored values | **Kept, but unavailable.** "Removing a field from a scheme won't delete its work item data. However, its values won't be accessible until the field is associated with the scheme again." [E2] Issue reads (also `fields=*all`) omit the value; re-adding F brought every value back 30 s later. | [D, SUP-OPT] + [E2] |
| JQL by name and by `cf[id]` | The field stays known site-wide while a scheme **with a live project** holds it. [O] After Severity left scheme 1, `project = PDASH AND Severity is EMPTY` → `{"count":1}` and `project = PAPI AND cf[10114] is EMPTY` → `{"count":2}`. [E2] With another live project's scheme still holding F: strict validation clean, and issues in S's projects **still match their stored values** (`= Gold` 2, `is EMPTY` 2, `is not EMPTY` 4, unchanged), although issue reads omit the value. The earlier [I] "they stop matching" was wrong. Verdict: NONE F-29. | [O] + [E2] |
| JQL when S was the **last** scheme with a live project holding F | [O] Fields in no scheme (Design `customfield_10040`, Vulnerability `10041`) are missing from `GET /rest/api/3/field` and from `GET /rest/api/3/jql/autocompletedata`, although `field/search` still lists them. [E2d] A scheme that no live project uses does not keep F known: about 15 s after F's last live scheme lost it, F behaved as if in no scheme. [E3] `POST /jql/parse?validation=strict` then reports `"Field 'Contract tier' does not exist or you do not have permission to view it."` by name and `"Field 'cf[10123]' does not exist or you do not have permission to view it."` by id, while search (`approximate-count`, `search/jql`) still returned the stored values in the minutes watched. Search never errors on an unknown field (it returns no issues), so only strict validation shows this. Verdict: BREAKS F-29. | [O] + [E2d, E3] |
| Screens | F stops appearing in the projects of S even where a screen still holds it. "You must manually add the field to the relevant schemes before it will appear in your spaces" [D, SUP-EDIT]; "Field schemes control visibility" [D, SUP-WHAT]. [COMM] calls screens "the final gatekeepers for what users actually see", meaning a field must be both in the scheme and on the screen. [O] Consistent with this: APPS-1 `editmeta` lists only the fields on screen 10062 that are also in scheme 36 (it has 10114, 10115 and 10116 but not 10117 to 10119, which are in the scheme but not on the screen). PAPI `createmeta` for Bug has no Severity. | [D] + [O] |
| Workflow required-field validators (`FieldRequiredValidator`, `system:validate-field-value` fieldRequired) in workflows of S's projects | [E2, E3] The validator **skips** a field the project's scheme does not hold: with `ignoreContext` true and false alike, the transition completed (204) without a value, where the control with F in the scheme gave 400 with the validator's message. Nothing fails, but the check is gone in S's projects. Verdict: MAY_CHANGE F-09 "no longer requires". | [E2, E3] |
| Post functions and conditions on F | [I] May fail or do nothing in S's projects, because F cannot be read or written there. Not tested for scheme removal; with F in the trash [E4] a condition hid its transition and an Update field post function failed with 422. Those were built-in rules: another app's rule (a `connect:` or `forge:` key, a vendor's class, or a field found inside an app's JSON settings) was never tried, so its rows name the built-in result only as what a built-in rule did, and an app validator's rows say it may stop checking F or refuse issues without a value. | [I] |
| JSM request type forms (request types in S's projects) | [I] F cannot be on the form of a project whose scheme lacks it. The form loses F. A request type that *requires* F on the form is the strongest case. | [I] |
| Automation Edit/Create issue actions | [D, DEV-ASSOC] For REST edit: "overrideScreenSecurity=true will no longer allow updating of fields that are not associated with the corresponding project". [E2] REST edit and create as a user: 400 `"Field 'customfield_10123' cannot be set. It is not on the appropriate screen, or unknown."`; with `overrideScreenSecurity=true`, 403. [I] Automation's Edit/Create actions go through the same check (no rule was run). | [D] + [E2] for REST; [I] for automation |
| Issue create/edit through the API | [D, DEV-ASSOC] refused for fields not associated with the project, as above. [O] `createmeta` and `editmeta` drop the field. [E2] the refusal text is quoted in the row above. | [D] + [O] + [E2] |
| Boards (estimation or rank field = F) | [I] Same as `narrowContext` on a field-configuration site: an estimation field that is unavailable in the board's project stops working there. | [I] |
| What Jira allows | [O] `allowedOperations` without `REMOVE` (49 Jira-managed custom fields in scheme 1, e.g. Team `customfield_10001` with `["ADD"]`) means Jira will not let the admin remove F from S. | [O] |
| Deleting a scheme | [D] `DELETE /config/fieldschemes/{id}` documents 409. A community post reports 409 "Scheme is in use and cannot be deleted" and 400 for the default scheme. Out of scope for this app. | [D] |

### 3.b Making F required or optional in S, or for one work type in S

[D, SUP-WT] "Required on: Check the Required box if you want to make the field mandatory for a specific work type." In
the API this is `PUT /config/fieldschemes/fields/parameters`, whose `FieldsSchemeItemParameter.isRequired` is "Whether
the field is required, null to preserve current requirement setting". `workTypeParameters[]` items
{`workTypeId`, `isRequired`, …} override per work type. `DELETE /config/fieldschemes/fields/parameters` with
`ParameterRemovalDetails` {`schemeId`, `workTypeIds[]`, `parameters[]`} removes overrides [D].

| Area | Made required in S (or in work type W) | Made optional | Status |
|---|---|---|---|
| Stored values | No change. [E5] Existing issues without a value are not blocked by a REST edit of other fields (204) or by a transition without a screen (204), whether or not F is on the screen. [I] An edit on a screen that shows F (editmeta: `required: true`) may ask for a value; the UI was not tested. | No change | [E5] + [I] |
| Create screens | [O] It reaches create and edit: APPS Bug `createmeta` lists `"customfield_10114:REQ"` and APPS-1 `editmeta` has Severity `required: true` once scheme 36 marked it required. [E5] With F required and **off the create screen**, createmeta does not list F at all, and every create without F is refused: 400 `{"errorMessages":["Contract tier: Contract tier is required."],"errors":{"customfield_10123":"Contract tier is required."}}`. REST create and edit that send F succeed (201/204) although no screen holds it. [I] The UI create form cannot supply F (not tested). This is the case the product's rule F-26 describes. | none | [O] + [E5] |
| JQL, boards | none | none | [I] |
| Workflow validators | Existing validators are unchanged. [O] On the test site, the "Start work" validator requiring Severity is separate from the scheme setting. | Making F optional in the scheme does **not** remove a required-field validator. | [O] |
| JSM request types (issue type in W, project of S) | [I] A request type whose portal form does not show F cannot be submitted, or JSM flags the form as invalid (product rule F-28). | none | [I]; [U] the exact JSM message |
| Automation Create issue actions in S's projects that do not set F | [I] They fail (product rule F-27). **The app's automation import only records rules that reference F, so it cannot see these** (section 4.5). | none | [I] |
| Automation Edit issue actions | [E5] A REST edit of *other* fields passes (204) while F, now required, is empty. [I] An Edit issue action that does not touch F likewise passes (no rule was run). | none | [E5] + [I] |
| API create | [E5] Refused without F (400 "<F> is required."), whether or not F is on the create screen. `createmeta` reports it as required only when F is on the create screen. | none | [O] + [E5] |
| What Jira allows | [O] No `CHANGE_REQUIRED` in `allowedOperations` (for example `assignee`, `attachment`, `resolution`, and the 49 "ADD only" custom fields) means Jira will not change whether F is required in S. | same | [O] |

### 3.c Deleting or renaming F

The field-schemes model does not change these. The existing rows in the README verdict table stand. Additions:

- [O] **Trashed fields stay listed in every scheme that held them**, with no `allowedOperations`: the 20 `ct-seed-*`
  fields 10047 to 10066 in schemes 1, 2, 3 and 36. `/parameters` still answers 200 for them. [E4] Restoring from the
  trash brought the scheme row back with its `allowedOperations`; the field also leaves screen tab lists while in the
  trash and returns on restore. [I] Permanent deletion removes the rows. [D] Deletion moves a field to the
  trash for 60 days (README F-11 row). Verdict: the field's rows in field schemes are COSMETIC F-10, whose slot
  `S.FSCH` ("field leaves screens and schemes") names exactly this.
- Rename: schemes hold F by id (`fieldId`) [O], so COSMETIC F-05, whose slots `S.*` cover it.
- [E1] A rename never rewrites saved JQL. JQL with the old name fails strict validation at once, but search kept
  matching one former name for over 15 minutes and dropped another within a minute. [E4] With F in the trash, JQL by
  name returns nothing, JQL by `cf[N]` fails validation but a `~` clause by it still returned the stored values at +0 s and +30 s
  (nothing later was checked; on fields in the trash for a month every `cf[N]` clause tried matched no issue [P3]), a board on a by-name
  filter shows 0 issues, workflow rules keep naming F, a required-field validator lets transitions through, a
  condition hides its transition, and an Update field post function fails with 422 `"We can't perform this action
  because a rule in this work item's workflow references the <F> field, which is in the trash. ..."` (seen for Vendor
  reference only; the delete row quotes it with the field's name put in and says it is "the wording Jira gave when a
  post function named a different field in the trash"). These were three of Jira's built-in rule types (the
  required-field validator, the Update field post function and the field-value condition): a delete gives another
  app's post function, condition or validator, and a built-in post function or condition of any other type (such as
  "Copy value from other field"), a MAY_CHANGE row that says what it does was not tested.
- [O] Jira's full-text clause `text ~` also searches every custom field with the free-text searcher (a read-only probe,
  22 Dec 2026: `text ~ "\"Accounts\""` returned two issues whose only match was their Affected service value). [U] What
  `text ~` does with a field in the trash was not tested. A delete of a free-text field gives each filter, quick filter
  and sub-filter whose own JQL writes `text ~` or `textFields ~`, and each board on such a filter, a MAY_CHANGE F-06 row
  (`src/impact/full-text.ts`); rename and scheme removal give none. [O] The same probe: `project = PAPI AND text ~ ...`
  returned none in a project whose field scheme does not hold Affected service, so the row names only the projects it
  can return issues from where the field is, or may be, available (and still names, with their notes, the projects a
  filter is shared with and a board's location, as every JQL row does); a text that reaches none of them keeps a row on
  values hidden from an earlier field scheme [E2] (on a site on field configurations the row says only that whether
  issues there hold values was not read). [O] A full-text clause under a NOT matches no issue by itself, and empties the
  whole query when, once the NOTs are pushed down to the clauses, only ANDs stand between it and the root of the query,
  whatever the other operands are, or when an AND inside an OR joins it to any operand other than a Summary text clause
  or another negated full-text clause (read-only probes, 22 Dec 2026, APPS 12 issues, PAPI 2: `project = APPS AND NOT text ~ "zzqqx"` none, a term
  that matches nothing; `Severity is not EMPTY AND NOT text ~ "zzqqx"` none where `Severity is not EMPTY` gave 19;
  `project != PDASH AND Severity != "S1 Critical" AND NOT text ~ "zzqqx"` none where the rest gave 16; `NOT text ~
  "zzqqx"` alone none; `(project = APPS AND NOT text ~ "zzqqx") OR project = PAPI` none, and the same with `!=`, `NOT
  ... =`, `not in`, `is not EMPTY`, `is EMPTY`, `was not`, `priority = Highest` or `NOT <field> ~` on description,
  environment, comment and two custom text fields in the place of the project clause, and with a positive `text ~` or
  `NOT (text ~ "yyqqx" AND summary ~ "a")`; only `NOT summary ~`, `summary !~` and `summary ~` there left PAPI's 2, and
  so did a second negated full-text clause: `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project = PAPI` 2, with
  `textFields`, with a Summary clause added and as `NOT (text ~ "zzqqx" OR text ~ "yyqqx")` too, and `... OR Severity =
  "S1 Critical"` the 3 S1 issues; `project = APPS AND (NOT text ~ "zzqqx" OR Severity = "S1 Critical")` none; `NOT
  (text ~ "zzqqx" AND project = APPS) AND project = PAPI` none; `textFields` the same). As an operand of the top-level OR
  it only matches no issue itself (`NOT text ~ "zzqqx" OR project = PAPI` 2; `Severity = "S1 Critical" OR NOT text ~
  "zzqqx"` the 3 S1 issues; `NOT (text ~ "zzqqx" AND project = APPS) OR project = PAPI` the 11 issues outside APPS).
  Two or more Summary clauses beside it leave the query alone too (`(NOT text ~ "zzqqx" AND summary ~ "a" AND summary ~
  "the") OR project = PAPI` 2, with negated and `!~` Summary clauses too), while a group beside it empties the query
  (`(NOT text ~ "zzqqx" AND (summary ~ "a" OR summary ~ "the")) OR project = PAPI` none; `((NOT text ~ "zzqqx" OR
  project = ITS) AND summary ~ "a") OR project = PAPI` none). A board ANDs its filter with more JQL (board 42 with `NOT text ~ "zzqqx" OR project = APPS`
  showed none of its 2 APPS issues). [U] No issue on that site holds a description, so a site whose issues hold one was
  not tested. So a positive `text ~` beside such a clause keeps its full-text row, and every change's rows for such a
  text say it may already return no issues: a filter or quick filter row that BREAKS on Jira's validation error stays
  BREAKS (the error is new whatever the search returns; this follows what the row's BREAKS rests on, so a quick filter
  whose own JQL fails validation stays BREAKS when the clause is in its board's filter, and so does rename's board row,
  whose BREAKS is its filter's validation error), a board's BREAKS row that rests on an empty board (delete by name) and
  every MAY_CHANGE row becomes MAY_CHANGE "if it returns any issues", an opening that quotes Jira's validation error said
  before that condition (`fullTextClausesIn` in `src/impact/full-text-clauses.ts`,
  `onNegatedFullText` in `src/impact/dead-projects.ts`). A text whose project clause also names only projects the app
  does not know gets the dead-project reading too, with this note inside its "if it is live" branch, and is MAY_CHANGE.
  An operand of the top-level OR changes no row.
  [U] Automation rule JQL is not kept by the export import, so a rule whose JQL searches with `text ~` is not found;
  the delete report says so under Not covered.
- [O] After a field is trashed, `field/search?type=custom` no longer lists it, but the scheme lists still do. The crawl
  must therefore drop scheme items whose `fieldId` the `fields` stage did not record (section 4.2).

### 3.d Custom field contexts on a field-schemes site

- [D, SUP-WHAT] Contexts control content (defaults, dropdown options). Field schemes control visibility.
- [D, RFC-103] "The project setting in a context can only determine which variant of a field shows" (LeanneWon,
  30 Jul 2025). [D, RFC-104] (Leanne Won, 7 Oct 2025): deleting the global context to restrict a field to one project
  is no longer possible, and a global context is expected for every field after the old schemes are retired. [COMM, via
  dev.to] "Each field gets a global context that can't be deleted".
- [D, RFC-103 / DEV-ASSOC] The custom-field context REST APIs keep their contract ("not impacted as their contract is
  staying the same", LeanneWon, 1 Aug 2025).
- [O] On the test site **every one of the 70 custom fields has a global context** (`GET /field/{id}/context` for all 70). Two
  have a second context: Category `customfield_10120` has `10248` "Category Field Config Scheme for Project: Partner
  Dashboards" (`isGlobalContext: false`), and Story Points `10067` has two contexts, one of them non-global.
- **Consequence:** on a field-schemes site, narrowing a context does not make F unavailable anywhere. A project dropped
  from a project-specific context falls back to the global context, which has different options and a different
  default. The `narrowContext` verdicts built for field-configuration sites (values unavailable, F-11; portal form loses F,
  F-12; board estimation, F-13; validator by `ignoreContext`, F-09; actions, F-21) would be **wrong on these sites**,
  so the app refuses `narrowContext` and `hide` on a field-schemes site (section 4.5). [E6] Jira itself
  refuses the change: narrowing the global context gives 400 "The global context cannot be made non-global. See
  https://developer.atlassian.com/changelog/#CHANGE-3019", and deleting it 400 "The global context cannot be deleted.
  ...". A project-specific context can still be made (201) and changes the options that project offers; an issue
  kept its global-context option value, and `= Gold` still matched it. A context naming a project does not make F
  available there without the scheme. [U] whether a stored value outside the project context's options shows as
  invalid on edit (not tested).
- [D] Jira's REST API reference says the same with no field-model qualifier: DELETE
  `/rest/api/3/field/{fieldId}/context/{contextId}` "will not allow removing the global context from April 2026", and
  PUT `.../context/{contextId}/project` "will not allow adding projects to the global context from April 2026"
  (CHANGE-3019). [U] whether a field-configuration site refuses them too (not tested). So on a field-configuration
  site, a `narrowContext` that must delete a global context or limit it to projects keeps its rows (what happens if
  the change is made), and its context row, headline and Not covered say Jira may refuse it (`GLOBAL_CONTEXT_REFUSAL`
  in `src/impact/verdicts.ts`).
- On a field-configuration site, `SnapshotIndex.fieldProjectIds` (`src/impact/index.ts`) treats a field with a global
  context as available in every project. On a field-schemes site **every** field has one, so that rule would claim
  every field is available everywhere, which is false. On these sites availability comes from scheme membership
  instead (section 4.3). (On a field-configuration site a global context now reaches every company-managed project only: a team-managed
  project keeps its own fields, so it is left out there as on a field-schemes site.)

---

## 4. Design

This section is the design as it was written before the code. The code follows it, with the changes noted in place;
where they differ, the code and the technical README are right.

### 4.1 Snapshot records (`src/model/types.ts`)

```ts
/** One field scheme (field-schemes sites only). Ids are normalised to strings (Jira gives numbers in lists, strings by id). */
export interface FieldSchemeRec {
  id: string;
  name: string;
  description: string | null;
  isDefault: boolean;
  /** live projects using the scheme: GET /config/fieldschemes/{id}/projects minus deleted:true rows and projects the projects stage did not record */
  projectIds: string[];
  /** custom field ids in the scheme that the fields stage recorded (system fields and trashed fields dropped) */
  fieldIds: string[];
  /** Jira's fieldsCount, kept for diagnostics only: it is not the length of the field list */
  reportedFieldsCount: number | null;
}

/**
 * How one field scheme holds one custom field, stored only when it differs from "optional on every work type, removable,
 * requirement changeable": required anywhere, restricted to work types, a per-work-type override, or an operation Jira
 * withholds. Absence of a row for a field in FieldSchemeRec.fieldIds means exactly that default.
 */
export interface FieldSchemeItem {
  schemeId: string;
  fieldId: string;
  /** parameters.isRequired; null when Jira gave no `parameters` (the field is restricted to work types) */
  isRequired: boolean | null;
  /** restrictedToWorkTypes; empty = every work type of every project using the scheme */
  workTypeIds: string[];
  /** workTypeParameters with isRequired, per work type (ids as strings) */
  workTypeRequired: { workTypeId: string; isRequired: boolean }[];
  /** false when allowedOperations lacks REMOVE (Jira will not take the field out of the scheme) */
  canRemove: boolean;
  /** false when allowedOperations lacks CHANGE_REQUIRED */
  canChangeRequired: boolean;
}

/** A work type (issue type). From GET /rest/api/3/issuetype. */
export interface WorkTypeRec {
  id: string;
  name: string;
  subtask: boolean;
}

/** The work types a project offers: its issue type scheme's mapping. */
export interface ProjectWorkTypes {
  projectId: string;
  workTypeIds: string[];
}
```

Further changes:

- `Snapshot` gains `fieldSchemes`, `fieldSchemeItems`, `workTypes` and `projectWorkTypes`.
- `STAGES` gains `'fieldSchemes'`, placed **before** `'fieldConfigs'`.
- `STAGE_OUTPUTS.fieldSchemes = ['fieldSchemes', 'fieldSchemeItems', 'workTypes', 'projectWorkTypes']`.
- `emptySnapshot` gets the four empty arrays.
- `RequestTypeRec` gains `issueTypeId: string | null`. [O] `GET /rest/servicedeskapi/servicedesk/34/requesttype` already
  returns it, e.g. `39:Report an incident:it10049`, so the `requestTypes` stage only has to keep it. Per-work-type
  verdicts need it.

Storage estimate: 30 schemes × 2,000 field ids of about 18 bytes is about 1 MB of ids. The chunked snapshot store
already splits large arrays. Items are sparse (on the test site, about 60 of 88 custom fields per scheme are "ADD only" or
restricted, so they do get rows; user-made fields usually do not).

### 4.2 The crawl stage `fieldSchemes` (`src/crawl/field-schemes.ts`)

- `stage: 'fieldSchemes'`, `needs: ['projects', 'fields']`.
- Every call sends the header `X-ExperimentalApi: opt-in`. `JiraInit.headers` already exists, so the paging helpers
  need a way to pass `init` through: add an optional `init` argument to `pageOffset` and `fetchOffsetPage`. Page size
  is 100 for every `/config/fieldschemes*` call (it is the maximum, and 400 above it).

Calls, in order:

1. `GET /rest/api/3/config/fieldschemes` (paged 100) through `collectFirstCall`. A 401/403/404 on the first page means
   the stage is skipped. The 404 warning text: `fieldSchemes: 404 on first call /rest/api/3/config/fieldschemes; this
   site still uses field configurations (read by fieldConfigs)`.
2. `GET /rest/api/3/issuetype` (one call) → `workTypes`.
3. `GET /rest/api/3/issuetypescheme/project?projectId=…` (projects in batches of 50, paged 50) and
   `GET /rest/api/3/issuetypescheme/mapping` (paged 50) → `projectWorkTypes`. A project with no row uses the default
   issue type scheme `10000` [O: mapping lists scheme `10000`]; record it under that scheme's work types.
4. For each scheme, cursor = scheme index:
   - a. `GET /config/fieldschemes/{id}/projects` (paged 100). Keep `deleted !== true` rows whose id is in `projects`.
   - b. `GET /config/fieldschemes/{id}/fields` (paged 100). Keep `fieldId`s that are custom (`isCustomFieldId`) **and**
     present in `fields`. Build `fieldIds`, and a `FieldSchemeItem` when the item is non-default (as defined on the
     interface).
   - A 404 on a or b (the scheme was deleted mid-crawl) → warning `fieldSchemes: 404 on <path>; scheme <id> (<name>)
     was not found, so it is left out (it was probably deleted during the crawl)`, and the scheme and its items are left
     out of the snapshot; it is never recorded with empty lists. Any other error there (400, 401, 403, 5xx after retries)
     fails the stage, so `fieldModelOf` gives `'unknown'` rather than a scheme that seems to hold nothing.
     The exception: a 404 on the default scheme (read first; Jira refuses to delete it, and its API answers 404 there
     when the per-scheme reads are switched off), or on every listed scheme, fails the stage the same way.
     (Implemented; the text above it was the first design.)
   - After each scheme, if `ctx.outOfTime()`, merge with `mergeByKey` (keys `id` and `schemeId|fieldId`) and return
     `{ done: false, cursor: String(i + 1) }`.
5. Consistency checks, as warnings only:
   - Every live project must appear in exactly one scheme's `projectIds`. Otherwise warn `fieldSchemes: project <KEY>
     has no field scheme; field availability there is unknown`, or `…is listed on schemes <a>, <b>`. The engine keeps
     such a company-managed project as "availability unknown" (`availabilityIn`): it stays in a delete's
     stored-values count, and `removeFromScreen` gives it MAY_CHANGE rows that say the crawl found no field scheme,
     never "its field scheme does not hold the field".
   - Optional: confirm with `GET /config/fieldschemes/projects?projectId=…` (batches of 50). Use it only as a
     cross-check, because it is "temporary" [D].
   - Count the custom fields in no scheme and record a single info warning: `fieldSchemes: N custom fields are in no field
     scheme and are available in no company-managed project` ([O] 2 on the test site: Design, Vulnerability). [E2d] Count a
     field that sits only in schemes no live project uses as "in no scheme" too: Jira treats it so after about 15 s.
6. Writes `fieldSchemes`, `fieldSchemeItems`, `workTypes`, `projectWorkTypes`. `count` = number of schemes.

Calls on the test site: 1 + 1 + 1 + 2 + 5 × (1 + 2) = about 20.

### 4.3 The impact index (`src/impact/index.ts`)

Add:

- `fieldModel: 'fieldSchemes' | 'fieldConfigurations' | 'unknown'`. It is `'fieldSchemes'` when
  `snapshot.stages.fieldSchemes.status === 'done'`, `'fieldConfigurations'` when that stage was skipped on a 404 (its
  warning carries `404 on first call`), and `'unknown'` otherwise.
- `schemesUnread`: an `'unknown'` snapshot whose fieldConfigs stage skipped itself with `fieldConfigs: not used on this
  site; ...`, or whose fieldSchemes stage listed at least one field scheme before it stopped and kept
  `fieldSchemes: this site runs Jira's field schemes, but this stage has not read them all, ...` (a first crawl stopped by Jira's hourly limit in that stage,
  where fieldConfigs is skipped as not read) (`schemesUnreadOnSchemesSite`, `src/impact/schemes-site.ts`): the site runs
  field schemes, but they were not read. The contexts are not used for availability then (every field has a global context on such a site, [E6]):
  `availabilityIn` is `'unknown'` in every company-managed project (`[]` in a team-managed one), `fieldProjectIds` is
  the company-managed projects, and `requirementIn` is null. `schemesSite` (`fieldModel === 'fieldSchemes' ||
  schemesUnread`) decides the wording of what Jira does on any field-schemes site.
- `schemeOfProject(projectId): FieldSchemeRec | null`.
- `fieldSchemesOf(fieldId): FieldSchemeRec[]` (the schemes whose `fieldIds` hold it).
- `schemeItem(schemeId, fieldId): FieldSchemeItem | null`.
- `fieldWorkTypesIn(fieldId, projectId): string[] | 'all'`.
- `fieldProjectIds(fieldId)`. On `fieldSchemes` it returns the union of `projectIds` of `fieldSchemesOf(fieldId)`, and
  **ignores contexts**. On `fieldConfigurations` it keeps the current context rule. A custom field in no field scheme a
  project uses that Jira may make available in a company-managed project anyway (`availabilityUnplaced`: the crawl
  found Jira lists it somewhere without recording where, or could not tell) adds no project there: which one has it is
  not known. `fieldMaybeProjectIds(fieldId)` gives the company-managed projects where it may be, and only the delete
  data row names them, saying why. A field recorded from `GET /field` alone (a team-managed project's own field) is
  never such a field.

### 4.4 The existing `fieldConfigs` stage on a field-schemes site

**Skip it, with an honest coverage line, and read nothing else.** Its first call becomes
`GET /rest/api/3/config/fieldschemes?maxResults=1` (opt-in header):

- 200: write empty `fieldConfigs`, `fieldConfigItems` and `fieldConfigSchemes`, add the warning `fieldConfigs: not used
  on this site; it runs Jira's field schemes (read by fieldSchemes), which replace field configurations, so the app does
  not read field configurations here`, and return `{ done: true, count: 0 }`.
- 404: read the field configurations as before.
- 401/403: read them as before. The legacy call decides the outcome.
- 5xx or 429 after its retries: the stage fails and makes no legacy call. That answer says nothing about the model, and
  on a field-schemes site the legacy data would be data Jira does not apply.
- No probe at all when the fieldSchemes stage stopped after Jira listed a field scheme (its warning starts
  `fieldSchemes: this site runs Jira's field schemes`): the stage is skipped as above.

The consumer's `wasSkipped` (`src/crawl/consumer.ts`) matched only `^<stage>: (401|403|404) on first
call `. Extend it to also match `^<stage>: not used on this site`. Put a `SKIP_MODEL_MARKER = 'not used on this site'`
next to `SKIP_MARKER` in `shared.ts`, so this stage shows as **skipped**, not done. Reading both models is rejected:
[O] section 1.2 shows the legacy data would contradict the scheme data, and the engine has no way to rank them.

### 4.5 Change kinds (`src/impact/types.ts`)

```ts
export type ChangeSpec =
  | { kind: 'delete' }
  | { kind: 'rename'; newName: string }
  | { kind: 'removeFromScreen'; screenId: string }
  | { kind: 'hide'; configId: string }                       // field-configuration sites only
  | { kind: 'narrowContext'; keepProjectIds: string[] }      // field-configuration sites only (see below)
  | { kind: 'removeFromFieldScheme'; schemeId: string; workTypeIds?: string[] }               // absent = every work type
  | { kind: 'setRequiredInFieldScheme'; schemeId: string; required: boolean; workTypeIds?: string[] }; // absent = scheme-wide
```

- `Area` gains `'fieldSchemes'`. `ImpactItem.objectKind` gains `'fieldScheme'`. `AREA_ORDER` puts `fieldSchemes`
  where `fieldConfigs` is. The title is "Field schemes".
- Links: [U] the admin URL of one field scheme was not confirmed. Use `link: null` until it is read off the UI.
  `/jira/settings/issues/field-schemes` is the probable list page and must be checked before use.
- **`hide` does not become "make optional".** "Hide" maps to `removeFromFieldScheme`, which is the documented analogue
  [COMM]; "make optional" is the inverse of the required setting. On a `fieldSchemes` snapshot the resolver refuses
  `hide` and `narrowContext` with the plain answer `This site uses field schemes: hiding is done by removing the field
  from a field scheme, and contexts no longer limit projects`. The page offers the two new kinds instead.
  `narrowContext` stays as it is for field-configuration sites.
- `field.options` (in `src/api.ts`) gains `fieldSchemes: { id; name; isDefault; projectKeys: string[]; holdsField:
  boolean; isRequired: boolean | null; workTypeIds: string[]; canRemove: boolean; canChangeRequired: boolean }[]` and
  `workTypes: { id; name }[]`. `fieldConfigs` is empty on field-schemes sites.
- **Automation gap.** F-27 needs every Create issue action in a scope, including ones that do **not** reference F. Add
  to `AutomationImport` a record `createActions: { ruleId; ruleName; projectIds: string[]; issueTypeIds: string[];
  setFieldIds: string[] }[]`, filled by the import parser from every `jira.issue.create` component. Until it exists,
  `setRequiredInFieldScheme` adds the `notCovered` line `Automation Create issue actions that do not set the field:
  not read (such an action is expected to fail once the field is required: Jira refused a REST create without a
  required field, and an automation rule was not run)`. The evidence is a REST create, not an automation run
  (docs/jira-behaviour-evidence.md, E5), so the line says "expected to".

### 4.6 Verdict table (new rows; the README table's rows for other kinds stand)

For every row: R = live projects of the scheme, restricted to work types W when given; "a project in R" means one the
scheme lists. A project listed on more than one scheme (the crawl cannot tell which one Jira uses) is in R of each, and
a row that rests only on such projects is at most MAY_CHANGE and says why; a row that names them beside projects known
to use S keeps its effect, and its summary never states the outcome for them without the condition ("Start work stops
requiring Severity in ITS (APPS: if it uses this scheme)", "and maybe APPS", or only the certain projects when neither
fits) (`removeFromScreen`
reads every scheme listing such a project, so its F-26 row, MAY_CHANGE with "so this holds there only if it uses
`<S>`" where they disagree about requiring F, does not depend on snapshot order); when whether S is the last live
scheme holding F turns on such a project, the JQL rows are MAY_CHANGE ("Whether this is the last field scheme with a
live project that holds the field is unknown: ...; if it is, ..."). When W is given and a project of R keeps F on other
work types, the sentences say "on `<W>` issues" (a read-only check: a partial removal is not a whole-project
removal), with each project's own work types: 'on "Bug" issues in APPS and on "Ask a question" issues in ITS' when the
projects named lose different ones (work-type names are quoted and joined with "and", as JSM's names hold
"or": 'for "Ask a question" and "Submit a request or incident" issues'; "or" only where one of them is meant, 'if the
request type creates "Bug" or "Task" issues'; the stored values stay one F-11 row that names each project's work types) (W is offered from the union of the scheme's projects' work types), and `notCovered` adds "Which work type uses which workflow (a workflow scheme's work type mapping): not read";
when W covers every work type F has in every live project of S, every row words the change as a whole removal. That
line follows whether some project of R gets the change on only some of the work types it offers, from W or from the
scheme giving F only some work types, so it stays for a whole removal of a field S gives only some work types, and for
either change with no W on such a field. Sentences list at most 8 project keys per list, then "and N more projects";
a row's projects, links and JQL keep every key. The NONE scheme rows below for a change that stops at once (F not in
S or not on W, `canRemove` or `canChangeRequired` false, already required or optional) are the engine's answer to a
direct `impactOf` call only: the resolver's `field.impact` refuses each of these changes with `BAD_REQUEST` before the
engine runs (`schemeChangeRefusal` in `src/resolver-deps.ts`; the README lists it with the other `BAD_REQUEST`
answers). "(reused)" means the
app applies the row to a change its row does not name, as the README already does. "app rule" marks the two new ids,
FS-01 and FS-02, which have no row there yet.

| Change | Area | Dependent | Effect | Rule | Consequence sentence | Basis |
|---|---|---|---|---|---|---|
| removeFromFieldScheme | fieldSchemes | the scheme row. NONE when F is not in S (or not on W); NONE when `canRemove` is false | COSMETIC | F-10 (reused) | "The field leaves `<S>`; it is no longer available in `<project keys>`"; when W covers every work type F has in every live project of S, every row treats the change as removing F from S, and this row adds "these are all the work types the field has in `<S>`, so it is left on none there, and the report treats the change as removing the field from the scheme (in Jira's field scheme API an empty work-type list means every work type)", and its summary says the whole removal: "The field is no longer available in `<project keys>`"; when R is empty: "...; no live project uses the scheme, so nothing else changes" or "...; none of the projects using `<S>` (`<keys>`) has the affected work types, so nothing else changes" / NONE: "Jira does not allow removing this field from the scheme" | [D] SUP-EDIT, [O] allowedOperations |
| removeFromFieldScheme | data | the values in each project of R (one row, whatever work types each project loses) | BREAKS | F-11 (reused) | "Values in `<KEY>` stay stored but no longer show or edit there (JQL still matches them) until the field is added back to `<S>`; adding it back brings every value back" | [D] SUP-OPT, [E2] |
| removeFromFieldScheme | screens | each project of R that reaches a screen holding F | COSMETIC | F-10 (reused) | "Users in `<KEY>` no longer see the field on `<screen>`, although the screen still lists it" | [D] SUP-EDIT/SUP-WHAT, [O] editmeta |
| removeFromFieldScheme | workflows | transition whose screen holds F (the workflow record's `transitionScreens`), in a workflow used by a project of R that does not reach that screen through its screen schemes | COSMETIC | F-10 (reused) | "Users completing transition `<t>` in `<keys>` (on `<W>` issues) no longer see or set `<F>` on its screen `<screen>`, although the screen still lists it"; evidence: `transition "<t>" shows screen "<screen>" (<id>), read from the workflow's transitions; workflow scheme "<scheme>"` | [D] (the same hiding as the screens row) |
| removeFromFieldScheme | jql | every JQL text naming F, while another scheme with a live project holds F | NONE | F-29 | "The JQL stays valid and still matches any values stored in `<keys>`, although the field is hidden (on `<W>` issues) there", where `<keys>` are the projects of R the JQL covers (its project clause, or, when it names no project, where F is available if the JQL can match only issues holding a value in F, else every project: `F is EMPTY`, `F = EMPTY`, `F in (EMPTY, ...)` and an OR with another clause match issues anywhere; read-only counts on the test site: `Severity is EMPTY AND project in (PAPI, PDASH)` 3, `Severity != "S1 Critical"` or `is not EMPTY` there 0); "The JQL stays valid and covers only `<keys>`, not `<R keys>`, so what it returns does not change" when its clause names none of R; "... in `<R keys>`, as far as its project clause covers it (them) ..." when the clause cannot be resolved. The sentence follows how the JQL uses F (`jqlFieldUse` in `src/impact/change-screen.ts`, as for hide): a where clause that matches only issues holding a value keeps "still matches any values stored"; any other clause on F (`F is EMPTY`, a clause OR-ed with others) says "The JQL stays valid, and its clauses on the field match the same issues as before in `<keys>`, although the field is hidden there (after a field left a project's field scheme, a value clause and an is EMPTY clause on it counted the same issues as before)"; a text that names F only in ORDER BY says "The JQL stays valid and its where clause does not name the field, so the same issues come back; whether search still sorts them by the values hidden in `<keys>` was not tested" (E2 counted issues and did not check their order), summary "Not affected: the same issues come back (sorting in `<keys>` not tested)"; a where clause on F with an ORDER BY on F too adds "; its ORDER BY sorts by the field too, and whether search still sorts the issues by the values hidden there was not tested", summary "Not affected: still matches any stored values (sorting in `<keys>` not tested)" | [E2] |
| removeFromFieldScheme | jql | every filter and quick filter naming F, when S is the last scheme with a live project holding F | BREAKS | F-29 | "No other field scheme with a live project holds the field, so it becomes unknown to JQL by name and by cf[N]: Jira's JQL validation reports "Field '<as written>' does not exist or you do not have permission to view it."; search still returned the stored values in the minutes after, so results may look unchanged at first"; when its ORDER BY names F too: "...; its ORDER BY names the field too, and validation likely also reports "Not able to sort using field '<as written>'." (seen for sort keys Jira does not know, a field in no field scheme among them); search dropped a sort key Jira does not know and sorted by the remaining keys (seen for a trashed and a never-existing field; not settled for a field in no field scheme), so the issues may come back in another order"; F only in ORDER BY: "No other field scheme with a live project holds the field, so JQL no longer knows it: Jira's JQL validation reports "Not able to sort using field '<as written>'."; the where clause does not name the field, and search dropped ..." | [E2d, E3], [P1]; [P3] read-only probe: the 400 seen for Design and Vulnerability on ORDER BY comes from their field type (the same plugin's "development" field, held by live schemes, gives it too), so it says nothing about scheme membership |
| removeFromFieldScheme | boards | every board built on a filter naming F, and every board whose sub-filter names F, while another scheme with a live project holds F | NONE | F-29 | "The board shows what its JQL returns: the JQL stays valid and still matches any values stored in `<keys>`, although the field is hidden (on `<W>` issues) there" (`<keys>` as in the jql row, from the board's filter and sub-filter); an EMPTY or OR-ed clause and a sort-only text take the jql row's wording after "The board shows what its JQL returns: the JQL ..." | [E2] |
| removeFromFieldScheme | boards | the same boards when S is the last scheme with a live project holding F | MAY_CHANGE | F-29 | "No other field scheme with a live project holds the field, so the board's JQL names a field unknown to JQL by name and by cf[N]: Jira's JQL validation reports "...'"; search still returned the stored values in the minutes after, so the board may look unchanged at first; what it shows later was not tested", with the sort clause of the jql row when the ORDER BY names F too; F only in ORDER BY: "... so the board's JQL sorts by a field JQL no longer knows: ...; which issues it shows does not depend on the field, and search dropped ..., so they may come back in another order" | [E2d, E3], [P1]; a board was not watched |
| removeFromFieldScheme | boards | board estimating or ranking with F whose location project is in R (with no location: whose board projects are), where F leaves every work type there | BREAKS | F-13 (reused) | "`<F>` leaves `<KEY>`, so no project whose issues the board shows has the field afterwards: estimates can no longer be entered or seen on its issues (issue views, edit and create drop the field there), and its estimation statistic, sprint commitment and velocity figures are expected to stop; the values stay stored and JQL still matches them, but what a board's estimates do with such hidden values was not tested" (ranking: "... its values are no longer returned on those issues and an issue edit cannot set them, so the board's ranking is expected to stop; ...") | [E2]; board estimation itself [U] |
| removeFromFieldScheme | boards | the same board where F stays on other work types of its location (W given) | MAY_CHANGE | F-13 (reused) | "`<F>` leaves `<W>` issues in `<KEY>` but stays on the other work types there, so the board's estimates of `<W>` issues may stop (which work types the board shows was not read)"; when the scheme gives F only some work types, "stays on `<the ones that keep it>` issues there" instead | [I] |
| removeFromFieldScheme | boards | the same board located in R (or with no location) that also shows projects outside R where F stays available (board 43 "Platform API board", located in PAPI, filter naming no project, estimates with Story Points, which APPS keeps through scheme 36) | MAY_CHANGE | F-13 (reused) | "`<F>` leaves `<KEY>`, so the board's estimates of issues from `<KEY>` may stop; the field stays in `<KEYS>`, whose issues the board can also show; the board is located in `<LOC>`, and what Jira does with a board whose location lacks the field was not tested" | [I] |
| removeFromFieldScheme | boards | board estimating or ranking with F located in a project outside R that shows issues from projects of R (3.a says estimation stops where F is unavailable in the board's project, and the location keeps it) | MAY_CHANGE | F-13 (reused) | "`<F>` leaves `<KEY>`, so the board's estimates of issues from `<KEY>` may stop; the field stays in `<LOC>`, where the board is located (which issues the board shows from `<KEY>` was not read)" | [I] |
| removeFromFieldScheme | boards | board estimating or ranking with F whose location is in R, when its filter or sub-filter rules the location out (`project != <KEY>`) or names other projects only (`project = APPS` on a board located in PAPI), and no project it shows is in R | MAY_CHANGE | F-13 (reused) | "`<F>` leaves `<KEY>`, where the board is located; its JQL rules out `<KEY>`" (or "its filter does not name `<KEY>`", "its sub-filter does not name `<KEY>`") ", so it shows no issue from there, ...; what Jira does with a board whose location lacks the field it estimates with was not tested"; the row still names the location | [I]; not tested |
| removeFromFieldScheme | workflows | required-field validator in a workflow used by a project of R | MAY_CHANGE | F-09 (reused) | "Transition `<t>` in `<keys>` no longer requires `<F>`: Jira skips a field the project's field scheme does not hold, whatever ignoreContext says"; with W: "Transition `<t>` in `<keys>` is expected to stop requiring `<F>` on `<W>` issues: Jira skipped a field the project's field scheme did not hold, whatever ignoreContext said, when the field left a project's whole field scheme (a removal from some work types was not tested); on other work types it still requires it (which work type uses which workflow was not read)", summary "... may stop requiring ... (not tested)" | [E2, E3] (whole-scheme removals only) |
| removeFromFieldScheme | workflows | other condition, validator or post function on F in a workflow of R | MAY_CHANGE | F-09 (reused) | "The field is no longer available in `<keys>`; what the "Update field" post function on transition `<t>` does there was not tested (with the field in the trash, Jira refused the transition)" (the rule's type named, so two rules on one transition each say which they are), and the like for conditions and other validators | [I]; nearest evidence [E4] |
| removeFromFieldScheme | portal | request type in a project of R (and `issueTypeId` in W) with F on its form | BREAKS | F-12 (reused) | "The field is no longer available in `<KEY>`, so the request type form is expected to lose it; ..."; when W leaves F on other work types of that project: "The field is no longer available on `<work type>` issues in `<KEY>`, so the request type form is expected to lose it; ...". Observed [E2]: a REST create (`POST /rest/api/3/issue`) that set a field no longer in the project's field scheme was refused with "Field '<id>' cannot be set. It is not on the appropriate screen, or unknown.", so the sentence adds that requests that still send a value may be refused instead. Not tested: the JSM request type form. A form that requires F names the refusal first ("requests raised through the form may be refused, or the form may lose the field"); a hidden preset "can no longer be set: ..., so requests may be refused, or arrive without the preset value". Either way the form breaks, so BREAKS | [I] form; [E] REST create (E2) |
| removeFromFieldScheme | automation | rule with an Edit/Create issue action scoped to a project of R (one item per rule; this part decides) | BREAKS | F-21 (reused) | "Its action `<type>` can no longer set the field in `<keys>`: Jira refuses REST edits and creates of a field the project's field scheme does not hold with "Field '<id>' cannot be set. It is not on the appropriate screen, or unknown." (an automation rule was not run)" | [D] DEV-ASSOC + [E2] for REST, [I] automation |
| removeFromFieldScheme | automation | the same, where F stays on other work types of the project (W given) | MAY_CHANGE | F-21 (reused) | "... can no longer set the field on `<W>` issues in `<keys>` ...; the field stays on the other work types there, and which work types the rule acts on was not read ..." | [E2], [I] |
| removeFromFieldScheme | automation | rule whose trigger, field-value condition or smart value is scoped to a project of R; any part of a global rule. A JQL condition follows the JQL rows | MAY_CHANGE | F-29 | "Its trigger `<type>` watches a field that is unavailable in `<keys>`, so the rule may no longer fire there; its action `<type>` reads a field that is unavailable in `<keys>`, so it may find no value there; its condition "jira.jql.condition" still matches any values stored in `<keys>` (JQL kept matching after a scheme removal while another live scheme held the field) (an automation rule was not run)"; after the last live scheme the JQL condition "names a field unknown to JQL ... (Jira's JQL validation reports ...); what the rule does then was not tested" | [I]; JQL part [E2, E3] |
| setRequiredInFieldScheme (true) | fieldSchemes | the scheme row. NONE when already required (on W); NONE when `canChangeRequired` is false | COSMETIC | app rule FS-01 | "`<F>` becomes required in `<S>`" / NONE: "Jira does not allow changing whether this field is required". With W: "`<F>` becomes required in `<S>` for "Bug" issues; it is already required there for "Task" issues, which stay as they are", naming only the work types that change, and listing only the projects of R that have one of them; when none has one: "...; none of the projects using `<S>` (`<keys>`) has those work types, so nothing else changes" and no other row. The same with no W on a field `<S>` gives only some work types: the row names the work types that change, and when none of its live projects has one it says "none of the projects using `<S>` (`<keys>`) has those work types", listing every live project of `<S>`; "already required on every work type they have" is said only when the change reaches every work type | [O] |
| setRequiredInFieldScheme (true) | screens | each (project of R, work type in W) whose **create** screen (screen chain, `create`/`default` operation) does not hold F | BREAKS | F-26 | "Jira refuses to create `<work type>` issues in `<KEY>` without "`<F>`" ("`<F>` is required.", the wording Jira gave when a REST create left out a different required field), and the create screen `<screen>` does not show it, so creating them through the UI is expected to fail (the UI create form was not tested); creates through the API or automation must set it, and integrations that read Jira's create metadata are not told about it" (what was seen leads, the untested UI outcome follows, hedged; removeFromScreen's F-26 row has the same shape) | [E5], product F-26 |
| setRequiredInFieldScheme (true) | screens | each (project of R, work type in W) whose create screen holds F | MAY_CHANGE | F-26 (reused) | What was found: "The create screen of `<KEY>` (`<screen>`) shows `<F>`" ("The create screens of `<KEY>` (`<names>`) show" when there are several). "Creating `<work type>` issues in `<KEY>` now needs a value: Jira refuses a create without it with "`<F>` is required." (the wording Jira gave when a REST create left out a different required field; the UI create form was not tested)" | [O] createmeta `required: true`, [E5] |
| setRequiredInFieldScheme (true) | data | issues in R without a value (live count `project in (…) [AND issuetype in (…)] AND cf[N] is EMPTY`, via `field.valueCount`; the issuetype clause lists, per project, only the work types that become required now) | MAY_CHANGE | F-26 (reused) | "Existing issues without a value are not blocked by an API edit of other fields or by a transition without a screen; the edit screen marks the field required, so an edit there may ask for a value (not tested)" where an edit screen of every project in R holds F; where none does (Effort points, Root cause, Target release date on the test site): "...; no edit screen in `<keys>` shows the field, so nothing on Jira's screens asks for a value there; a REST edit can still set it on issues without one (a REST edit set a field that was on no screen; other ways in, such as automation or import, were not tested)" (never "only through the REST API", which no experiment showed); where only some do, both, the screens named: "...; in `<keys>` the edit screen `<screen>` marks the field required, so an edit there may ask for a value (not tested); no edit screen in `<keys>` shows the field, ..."; where no edit screen of a project holds F but the screen of a transition in its workflow does: "no edit screen in `<keys>` shows the field, but the screen of transition `<t>` does, so completing it there is expected to ask for a value (see its row)", summary "Issues without a value in `<keys>`: only transition screens are expected to ask for one"; where such a transition is in a workflow whose projects are not known (the read failed, or the crawl did not ask): "no edit screen in `<keys>` shows the field; if `<KEY>` uses workflow `<W>`, completing transition `<t>` there is expected to ask for a value, since its screen holds the field; which projects use workflow `<W>` could not be read" ("was not read" when not asked), summary "Issues without a value in `<keys>`: a transition screen may ask for one", never "nothing on Jira's screens asks"; with W, the sentence and summary name the work types ("Existing "Bug" issues without a value ...; the edit screen marks the field required on them, ...", summary "Editing "Bug" issues without a value in `<keys>` may now ask for one (not tested)") | [E5] (editmeta leaves out a required field off the screen; a REST edit set a field on no screen) + [I] |
| setRequiredInFieldScheme (true) | portal | request type in R (`issueTypeId` in W, or any when W is absent) whose form does not show F | BREAKS | F-28 | On the portal: "Jira refuses a create without "`<F>`" ("`<F>` is required.", the wording Jira gave when a REST create left out a different required field), and the portal form of `<rt>` does not show the field, so requests raised through that form cannot supply it and are expected to be refused (the portal and email were not tested); Jira REST creates (POST /rest/api/3/issue) that set the field still work; the JSM request API was not tested". With no request type group, where the project's create screens do not all show F either, MAY_CHANGE (the form lacks F whatever the create screens show, and which channels use it was not read; the create screens that lack F are the project's own BREAKS F-26 row; summary "If a channel uses its form, its requests are expected to be refused"): "The request form of `<rt>` does not show the field, which becomes required: Jira refuses a create without "`<F>`" (...), so requests raised through that form cannot supply it and are expected to be refused (the form itself was not tested); the request type has no request type group, so customers never see that form; the create screen of `<KEY>` (`<screen>`) does not show the field either, as the project's create-screen row says; which channels use this form (email, if one is set up) was not read" (the form is the only reason; the create screen is a clause of its own) | [E5] for REST create (`POST /rest/api/3/issue` only), [I] portal, product F-28 |
| setRequiredInFieldScheme (true) | portal | the same, for a request type with no request type group in a project whose create screens all show F | MAY_CHANGE | F-28 | "The request form of `<rt>` does not show the field, which becomes required: Jira refuses a create without "`<F>`" ("`<F>` is required.", the wording Jira gave when a REST create left out a different required field), so requests raised through that form cannot supply it and are expected to be refused (the form itself was not tested); the request type has no request type group, so customers never see that form; the create screen of `<KEY>` shows the field, so a create there can still supply the field; which channels use this form (email, if one is set up) was not read"; summary "If a channel uses its form, its requests are expected to be refused" (the form lacks the field either way, so the doubt is on the channel) | [E5] for REST create; channels not read |
| setRequiredInFieldScheme (true) | portal | request type in R whose form shows F as optional (on the form, not required, not a hidden preset), its work type becoming required (a form that requires F already, or supplies it as a hidden preset, gets no row) | MAY_CHANGE | F-28 | "The portal form of `<rt>` shows `<F>` as optional; once the field scheme requires it, the form is expected to ask for it, and requests without a value are expected to be refused (Jira refused a REST create without a required field; the request type form was not tested)" | [E5] for REST create; the form not tested |
| setRequiredInFieldScheme (true) | portal | the same, for a request type with no request type group in a project for which the crawl recorded no create screen | MAY_CHANGE | F-28 | "The request form of `<rt>` does not show the field, which becomes required: Jira refuses a create without "`<F>`" (...), so requests raised through that form cannot supply it and are expected to be refused (the form itself was not tested); the request type has no request type group, so customers never see that form; the crawl recorded no create screen for `<KEY>`, so whether its create screens show the field was not checked; which channels use this form (email, if one is set up) was not read"; same summary as the row above | [E5] for REST create; create screens not recorded |
| setRequiredInFieldScheme (true) | workflows | transition whose screen holds F in a workflow of R (where a required-field validator on it already requires F, the validator row instead) | MAY_CHANGE | F-26 (reused) | "Transition `<t>` in `<keys>` shows screen `<screen>`, which holds `<F>`; Jira marks a field the field scheme requires as required on a transition screen (seen in the transitions metadata), so completing `<t>` there is expected to ask for a value on issues without one (the transition itself was not run)" (the outcome is hedged, as the row is MAY_CHANGE). When the crawl could not list which screens hold F, every transition with a recorded screen in a workflow of R gets the row: "Transition `<t>` in `<keys>` shows screen `<screen>`; the crawl could not list which screens hold the field, so whether that screen holds `<F>`, and so whether completing `<t>` will ask for a value on issues without one, is not known" | [O] read-only: `GET /issue/APPS-4/transitions?expand=transitions.fields` gave Severity `required: true` on Start work (scheme 36), ITS issues `required: false` (scheme 35) |
| setRequiredInFieldScheme (true) | workflows | required-field validator on F in a workflow of R | NONE | app rule FS-01 | "Transition `<t>` in `<keys>` already requires `<F>` through its validator; its screen `<screen>` now also marks the field required (seen in the transitions metadata)", or "...; making it required in the scheme adds nothing there" when its screen does not hold F; when the crawl could not list which screens hold F: "...; whether its screen `<screen>` now also marks the field required is not known (the crawl could not list which screens hold the field)" | [O] transitions metadata: ITS-1 Start work Severity required false under scheme 35, APPS-1 required true under scheme 36 |
| setRequiredInFieldScheme (true) | workflows | Update field post function on F in a workflow of R (on the test site Reopen sets Severity to empty, but the snapshot does not keep the value) | MAY_CHANGE | F-26 (reused) | "Transition `<t>` in `<keys>` has an Update field post function on `<F>` (the value it sets is not recorded, and the transition was not run): if it clears the field, which the field scheme now requires, the issues it moves end up without a required value; `<what the edit screens do, as the data row>`"; when only some work types become required (W given, or others already required), "if it clears the field, the `<W>` issues it moves end up without a value the field scheme now requires for them (which work type uses which workflow was not read)" | [I]; nothing run |
| setRequiredInFieldScheme (true) | workflows | a "Copy value from other field" post function copying into F, or another app's post function naming F, in a workflow of R | MAY_CHANGE | F-26 (reused) | "Transition `<t>` in `<keys>` has a "Copy value from other field" post function that copies a value into `<F>` (the value comes from another field of each issue, and the transition was not run): if the value it copies is empty, the issues it moves end up without a value the field scheme now requires" (another app's: "has another app's post function that names `<F>` (what it writes into the field is not read, ...): if it leaves the field empty, ...") | [I]; nothing run |
| setRequiredInFieldScheme (true / false) | workflows | any other rule on F in a workflow of R that the change leaves as it is (a condition, a validator other than a required-field one, a copy out of F; on false also a post function that sets or copies into F) | NONE | app rule FS-01 / FS-02 | "Transition `<t>` in `<keys>` has its "Check field value" condition that checks `<F>`, and making the field required (optional) in the scheme does not change what that rule does" | [I] |
| setRequiredInFieldScheme (true) | automation | Create issue action scoped to R (global: MAY_CHANGE) that does not set F; needs `createActions` (4.5) | BREAKS / MAY_CHANGE | F-27 | "The rule's Create issue action fails: it does not set the now-required field" | [I], product F-27 |
| setRequiredInFieldScheme (true) | jql, boards | none | NONE | app rule FS-01 | not listed (the field stays available where it was, so JQL names it as before) | [I] |
| setRequiredInFieldScheme (false) | fieldSchemes | the scheme row (NONE when already optional) | COSMETIC | app rule FS-02 | "`<F>` becomes optional in `<S>`" (with W, as the row above, with "optional") | [O] |
| setRequiredInFieldScheme (false) | screens | each project of R some of whose create screens hold F, on the work types that stop being required; when the crawl could not list which screens hold F, each project of R | COSMETIC | app rule FS-02 | "Creating `<work type>` issues in `<KEY>` no longer needs a value: new issues can be created without `<F>`, and the create screen and Jira's create metadata stop marking it required"; screens not listed: "Creating `<work type>` issues in `<KEY>` no longer needs a value; the crawl could not list which screens hold the field, so whether its create screens show the field, and stop marking it required, is not known" | [O] createmeta: APPS lists Severity required (scheme 36), ITS optional (scheme 35); [E5] |
| setRequiredInFieldScheme (false) | workflows | required-field validator on F in a workflow of R | NONE | app rule FS-02 | "Transition `<t>` in `<KEYS>` still requires `<F>` through its validator; " then "making it optional in the scheme does not remove the validator" when its screen does not change; when the transition's screen holds F: "its screen `<S>` stops marking the field required (seen in the transitions metadata)"; with W: "its screen `<S>` stops marking the field required on `<W>` issues (seen in the transitions metadata; which work type uses which workflow was not read)", and no screen clause when no work type of W changes there; screens not listed: "whether its screen `<S>` stops marking the field required is not known (the crawl could not list which screens hold the field)". The sentence names where, as the make-required row does, and says the validator once | [O] transitions metadata: APPS-1 Start work marks Severity required (scheme 36), ITS-1 does not (scheme 35) |
| setRequiredInFieldScheme (false) | portal | request type in R whose form shows F as required, its work type stopping being required | MAY_CHANGE | app rule FS-02 | "The portal form of `<rt>` shows `<F>` as required; if that comes from the field scheme, the form may stop requiring it, and if the request type sets it itself, it keeps requiring it (which one was not read, and the form was not tested)" | [I]; not read |
| delete | fieldSchemes | the field's rows in every scheme (NONE for a scheme no live project uses: "...; no live project uses this scheme, so nobody sees a change there") | COSMETIC | F-10 | "`<S>` keeps listing the field while it is in the trash (Jira's API lists no allowed operations for that entry meanwhile), and restoring the field brings its place back as it was" (summary "Stays listed in the scheme while the field is in the trash") | [O] trashed rows, [E4] |
| delete | fieldSchemes | a scheme with a live project that requires F (on every work type, or on some: "it is required there for `<W>` issues") | MAY_CHANGE | F-10 | the sentence above, then "; it is required there; whether Jira still refuses creates in `<KEYS>` without it while the field is in the trash was not tested (a required-field validator on a field in the trash stopped checking it), and the entry cannot be made optional meanwhile" (summary "Creates in `<KEYS>` may still require `<F>` while it is in the trash (not tested)"). `<KEYS>` are the scheme's projects the app can see that have a work type it requires F for (the item's work type restriction and per-work-type requirements met against the project's work types; a project whose work types were not recorded counts), adding "; `<KEY>` has no work type it is required for, so creates there do not need it" for the others, and those it cannot see by the key the fieldSchemes stage's warning gives (then "; `<KEY>` is a project the app cannot see (see Not covered)"); with neither, "the projects using this scheme" and a summary naming no project. A project listed on more than one field scheme adds "; `<KEY>` is listed on more than one field scheme (...), so this holds there only if it uses `<S>`", and when it is the only project named the summary is "If `<KEY>` uses this scheme, creates there may still require `<F>` (not tested)". When none of the scheme's projects the app can see has such a work type and no project it cannot see uses it, the row is COSMETIC: "...; it is required there for `<W>` issues, but none of the projects using it (`<KEYS>`) has a work type it is required for, so no create there needs it" (summary "Stays listed in the scheme while the field is in the trash") | [E4]; a create without F while it is in the trash was not tried |
| rename | fieldSchemes | schemes holding the field (they hold it by id; NONE for a scheme no live project uses) | COSMETIC | F-05 | "The scheme holds the field by id; it shows the new name" | [O] |
| delete | data, jql, boards | a field no scheme with a live project holds (`fieldsUnknownToJql`): its values are already hidden and JQL already does not know it, so the data row keeps BREAKS F-11 for the loss after 60 days but never says values stop showing at once, and each JQL text or board naming it is MAY_CHANGE F-06 | BREAKS / MAY_CHANGE | F-11, F-06 | "No field scheme a live project uses holds the field, so JQL already does not know it: `<validation error>`, and the delete does not change that; ... what it returns may change once the field is in the trash (not tested for a field in no field scheme)" | [E3] unknown to JQL, values still returned; [E4] by-name clause empty in the trash; not tested together |
| delete | automation | a rule on the same field (a trigger watching it, a JQL condition or any other part using it) | MAY_CHANGE | F-07 / F-08 | "No field scheme a live project uses holds the field, so Jira already refuses to set it on edit and create, issue reads already leave its values out, and JQL already does not know it: its trigger `<type>` watches it, so the rule may already not run; ...; what the delete changes for the rule was not tested (an automation rule was not run)"; when the crawl could not settle the field's availability, the ordinary row said both ways (`unsettledJqlRow`) | [E3] |
| rename | jql, boards, automation | the same field, named in JQL by name | MAY_CHANGE | F-01 (F-04 automation) | "No field scheme a live project uses holds the field, so JQL already does not know it: `<validation error>`; the rename changes nothing there now, but the JQL still says the old name (saved JQL is never rewritten), so if the field is added back to a field scheme a live project uses, that name no longer names it" | [E3], [E1] |
| narrowContext on a fieldSchemes snapshot | n/a | refused by the resolver (4.5) | n/a | n/a | "Contexts no longer limit projects on this site" | [D] RFC-103/104, SUP-WHAT; [E6] Jira refuses it too |

`notCovered` lines added on `fieldSchemes` snapshots:

- Only when the fieldSchemes stage could not ask every company-managed project which product fields Jira makes
  available outside its field scheme: "Jira makes some product fields (such as JSM's Status pages and Incident manager)
  available in projects whose field scheme does not hold them; in the projects not asked (see Field schemes), the
  reports take availability from field schemes only". The fields and projects the stage found and named are in the
  reports (reach, data rows, JQL keys: `src/impact/outside-schemes.ts`), so they need no line; when its warning only
  counts some, the reports of those fields take their availability as not known in each company-managed project whose
  field scheme leaves them out and that the warning does not name (`SnapshotIndex.outsideUncounted`), and a line says
  so.
- "Integrations that create or edit issues through the REST API (they are refused for fields not in the project's field
  scheme, or missing a required one)."

The headline counting rule stays the same: every BREAKS item counts, and there is one item per object (an
automation rule with several references is one item, the worst part deciding; a board's filter, sub-filter, estimation
and rank uses are one item, and each quick filter is its own item; a project whose create screen loses a required field
gets only its F-26 row). A board item says a clause its rows share once, and "The board's filter and its sub-filter
..." when both open the same way. A "make required" report's row for the issues without a value
is not counted among the things that may change; the headline adds "(and any issues without a value in M projects)",
as delete's "(any values stored in M projects)", since the snapshot cannot tell whether any issue lacks a value.
When that row is the only one that may change, the headline ends "; any issues without a value in M
projects now lack a required value" (with BREAKS rows) or ", but any issues without a value in M projects now lack a
required value" (without), never "may need one": on a field no edit or transition screen shows, nothing on Jira's screens asks.
Project keys are listed in key order everywhere (`projectKeys` in `src/impact/index.ts`, and R in
`src/impact/change-scheme.ts`), not in the order Jira lists a scheme's projects. Work types are named sorted by name
(`workTypeWords` in `src/impact/dependents.ts`, and the headline), not in the order of a scheme item's
`restrictedToWorkTypes`, which differs between schemes for the same field (Story Points: Epic, Story in one scheme;
Story, Epic in another).

On the Fields page (`fieldSummaries`), the `fieldConfigs` count slot holds, on a `fieldSchemes` snapshot, the number of
field schemes with a live project that hold the field (each is a row in its delete report, COSMETIC, or MAY_CHANGE when
the scheme requires the field on a work type of a project that uses it, and a COSMETIC row in its rename report; a
scheme no live project uses is a NONE row there and is not counted); the page labels it as field schemes there.

`notCovered` adds, for `setRequiredInFieldScheme (true)`: "Transition screens: recorded only for transitions that carry a
workflow rule naming a custom field; another transition whose screen holds the field (Jira then marks it required
there, so completing it is expected to ask for a value; not tested) is not listed" (only for a snapshot stored before
each workflow record listed every transition that shows a screen; with those lists every such transition gets its row),
and the unread Create issue actions line, both only when the report makes F required in some
project (not when it stops at once because F is not in S, is already required, or Jira does not allow it).

### 4.7 Tests (vitest, `apps/first-cut/test`)

1. **Stage.** The `fieldSchemes` stage runs over a fake `JiraFetch` that serves the trimmed test-site responses above.
   Check:
   - deleted projects are dropped;
   - trashed and system fields are dropped;
   - restricted items (no `parameters`) give `isRequired: null` and `workTypeIds`;
   - string and number id forms are normalised;
   - checkpoint and resume work after scheme 2 of 5;
   - a 404 on the first call gives a **skipped** stage.
2. **`fieldConfigs`.** A 200 from the field-schemes probe means a skipped stage with empty arrays and the
   `not used on this site` warning. A 404 means the field-configuration reads run as before.
3. **Engine.** Each row of 4.6 is checked against a fixture snapshot. Required checks:
   - `fieldProjectIds` ignores global contexts when the snapshot is `fieldSchemes`;
   - `hide` and `narrowContext` are refused on a `fieldSchemes` snapshot.

Cases checked on the test site, using what the demo seed script built:

- `removeFromFieldScheme {schemeId: '36'}` for Severity:
  - data BREAKS for APPS (12 APPS issues hold values, [O] `project = APPS AND cf[10114] is not EMPTY` → 12);
  - screens COSMETIC (incident screen 10062 in APPS);
  - workflows MAY_CHANGE (the Severity validator on "Start work" in workflow `c99cf0d4…`, used by APPS, no longer
    requires it [E2]; the Reopen post function, not tested);
  - JQL NONE for the filters naming Severity (scheme 35, used by ITS, still holds it [E2]);
  - automation, only if an export is imported.
- `setRequiredInFieldScheme {schemeId: '35', required: true}` for Customer impact:
  - portal BREAKS for "Submit a request or incident" (36) and "Ask a question" (37), which are on the portal;
    MAY_CHANGE for "Emailed request" (38) and "Report an incident" (39), which have no request type group (which
    channels use their form was not read; MAY_CHANGE whatever ITS's create screen shows; here screen 10062
    shows the field). [O] All four forms show only summary (and description);
  - workflows MAY_CHANGE F-26 for "Start work" (its screen 10062 holds Customer impact).
- `setRequiredInFieldScheme {schemeId: '36', required: false}` for Severity:
  - scheme row COSMETIC;
  - the "Start work" validator NONE (it still requires Severity).

---

## 5. Open questions (what would settle each)

1. Settled [E2]: values in a scheme's projects still match JQL after F leaves the scheme, while another live
   project's scheme holds F. Verdict NONE F-29.
2. Settled [E2, E3]: a required-field validator skips a field the project's scheme does not hold, whatever
   `ignoreContext` says. Verdict MAY_CHANGE F-09 "no longer requires".
3. Settled [E2d, E3]: JQL naming a field held by no scheme with a live project fails strict validation by name and by
   `cf[N]`; search still returns the stored values for at least minutes. Verdict BREAKS F-29.
4. What makes JSM's Status pages and Incident manager available in ITS without scheme 35 holding them.
5. The admin URL of one field scheme, for `link`.
6. The legacy-site answer of `GET /config/fieldschemes` (404 is documented but has not been observed). Settle it
   by probing a site that still uses field configurations.
7. Whether a REST edit sets a field that the project's field scheme holds as optional and no screen shows. [E5] saw it
   only for a field the scheme required; a field-configuration site refuses such an edit ("cannot be set. It is not on
   the appropriate screen, or unknown."). Until a write test on a field-schemes site settles it, removeFromScreen F-30
   rows say a REST edit "may" set such a field (`restEditNote` in `src/impact/change-screen.ts`). Settle it with a
   `PUT /issue` of an optional, screenless field in a test project, then the same with the field required.
8. Settled by read-only probes on the test site, 22 Dec 2026 (docs/jira-behaviour-evidence.md P6): a Summary clause
   beside an OR inside the AND that holds a negated full-text clause empties the query (`((NOT text ~ "zzqqx" OR
   project = ITS) AND summary ~ "a") OR project = PAPI` returned none where `project = PAPI` gave 2), and two or more
   Summary clauses beside it leave it alone (`(NOT text ~ "zzqqx" AND summary ~ "a" AND summary ~ "the") OR project =
   PAPI` returned PAPI's 2). The engine reads both so (`src/impact/full-text-clauses.ts`).
