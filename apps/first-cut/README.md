# Config Truth: how it works (`apps/first-cut`)

One complete, real path for one kind of Jira configuration: **custom fields**. The app crawls the site through
`asApp()` REST calls, stores a snapshot in Forge KVS, and the admin page answers "what would this change break?"
for one field, with the exact object, the exact reason, a link, and an honest list of what was not read.

This is the detailed technical description. The top-level `README.md` says what the app is for and how to install it.
The app imports nothing outside this folder and its npm dependencies, so Forge's bundler sees only this folder. Every
verdict carries a rule id (F-01 to F-32, FS-01, FS-02); the verdict table below lists each one the engine emits.

"The test site", named below, is the Jira Cloud site on which Jira's behaviour was observed; the experiments and probes are
recorded in `docs/jira-behaviour-evidence.md`, and the field-schemes research in `docs/field-schemes.md`.

## Layout

| Path | What |
|---|---|
| `manifest.yml` | one admin page (Custom UI), one resolver function, one queue consumer (900 s) |
| `src/index.ts` | the two handler exports: `handler` (resolver), `crawlConsumer` (queue) |
| `src/api.ts` | the page/resolver contract: method names, payloads, answers |
| `src/model/types.ts` | the snapshot records and stage list |
| `src/jira/fetch.ts` | the Jira seam (`JiraFetch`), JSON with 429/5xx retries (a read that got no answer is sent again only when it failed quickly; no retry is made when its wait would leave less than 180 s before Forge stops the invocation at 900 s), paging helpers |
| `src/forge/*` | the only files that import `@forge/api`, `@forge/kvs`, `@forge/events` |
| `src/store/*` | the KVS seam and the chunked snapshot store |
| `src/crawl/*` | the stage runners (`stage.ts` is the contract), one file per stage, `jql-refs.ts` for JQL field references |
| `src/impact/*` | the pure impact engine: snapshot + change -> `ImpactReport` |
| `src/resolver.ts` | the resolver methods over store + fetch |
| `ui/src/*` | the admin page (React, `@forge/bridge`), built by `scripts/build-ui.ts` to `static/admin` |
| `test/*` | vitest, run from the repo root: `pnpm test` (builds `static/admin` first, which the manifest test needs) |

## The crawl

Stages run in order, each in the queue consumer, within a time budget; a stage can checkpoint with a cursor.

| Stage | Calls | Writes |
|---|---|---|
| projects | `GET /rest/api/3/project/search` (paged 100) | projects |
| fields | `GET /rest/api/3/field/search?type=custom&expand=searcherKey,screensCount,contextsCount,isLocked,lastUsed` (paged 50; ordered by name, so a resume reads from a stored field a little before its cursor), `GET /rest/api/3/field` (clause names, system fields); at the stage's last invocation, `GET /rest/api/3/field/search?type=custom&id=...` (same expansions, 50 ids a call) for custom fields `GET /field` lists that the pages missed and for fields an earlier invocation stored that neither lists: a stored field it does not return is dropped, a listed one is kept from the list with a warning (lock state unknown) | fields, systemFields |
| contexts | per field: `GET /rest/api/3/field/{id}/context`, `/context/projectmapping`, `/context/issuetypemapping` (paged; mapping calls skipped for global/any-issue-type contexts) | contexts |
| screens | per field: `GET /rest/api/3/field/{id}/screens`; `GET /rest/api/3/screens`; `GET /rest/api/3/screenscheme?expand=issueTypeScreenSchemes`; `GET /rest/api/3/issuetypescreenscheme/project?projectId=...` (projects in batches of 50); `GET /rest/api/3/issuetypescreenscheme/mapping?issueTypeScreenSchemeId=...` (the issue type screen schemes the projects use and those the screen scheme list names, batches of 50, paged; it links each screen scheme to every issue type screen scheme that maps it; a 400/403/404 is logged and the links come from the screen scheme list's nested page only, with a warning for each screen scheme whose nested page was not complete) | screens, screenFieldUses, screenSchemes, issueTypeScreenSchemes |
| fieldSchemes | every `/config/fieldschemes*` call with `X-ExperimentalApi: opt-in`, paged 100: `GET /rest/api/3/config/fieldschemes`; `GET /rest/api/3/issuetype`; `GET /rest/api/3/issuetypescheme/project?projectId=...` and `/issuetypescheme/mapping?issueTypeSchemeId=...` (batches of 50; a company-managed project with no row gets scheme 10000, a team-managed one its own issue types); per scheme `/config/fieldschemes/{id}/projects` and `/{id}/fields` (custom fields the fields stage recorded; an item is kept only when it differs from the default: required, restricted to work types, or an operation withheld); checkpoints per scheme. A project row with `deleted: true` is dropped (logged); a live row (`deleted: false`) for a project the projects stage did not record (no Browse permission for the app, archived, or created during the crawl) stays out of the scheme's projectIds and becomes the warning `fieldSchemes: no project KEY (ID) is visible to the app, but it uses field scheme N (name), ...`, which every report lists under "Not covered" as a gap; the scheme still counts as in use (the consistency check, across checkpoints through the cursor's `:unseen=<ids>`, and the engine through `SnapshotIndex.unseenSchemeUse`). A 404 on the first call means the site still uses field configurations, a 401/403 that the model is unknown: both skip the stage | fieldSchemes, fieldSchemeItems, workTypes, projectWorkTypes |
| fieldConfigs | follows the fieldSchemes stage (done: skip; skipped on a 404: read); when that stage does not tell, first `GET /rest/api/3/config/fieldschemes?maxResults=1` (opt-in header): a 200 skips the stage as "not used on this site" (the legacy reads answer with stale data there), any other answer is logged and the legacy reads run; else `GET /rest/api/3/fieldconfiguration`, per config `/fieldconfiguration/{id}/fields` (keep hidden/required custom fields), `GET /rest/api/3/fieldconfigurationscheme/mapping`, `/fieldconfigurationscheme/project?projectId=...` | fieldConfigs, fieldConfigItems, fieldConfigSchemes |
| workflows | `GET /rest/api/3/workflows/search?expand=values.transitions` (paged 50; the only search that lists team-managed workflows), per workflow `/workflow/{id}/projectUsages` and `/workflowSchemes`, `GET /rest/api/3/workflowscheme` for names; checkpoints per workflow. Only when that endpoint is absent: the deprecated `GET /rest/api/3/workflow/search?expand=transitions,transitions.rules,statuses,schemes,projects`. Every rule's parameters are scanned for `customfield_NNNNN` values and known field keys | workflows, workflowSchemes, workflowRuleRefs |
| filters | `GET /rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id` (paged; the filter's owner is not read or stored); the JQL is stored with every user value replaced by `"(user)"` (`src/crawl/jql-redact.ts`: the values of user clauses such as assignee, reporter, creator, watcher, voter, Request participants and custom user-picker fields, the value after `BY`, the arguments of approver, pendingBy, updatedBy and the *LeadByUser functions, and any account-id or email shaped value), so no account id or email, and no name a user clause holds, is kept; field references, project values and saved-filter clauses are left as written; the projects a filter is shared with (project and project-role shares); field references found by `jql-refs.ts` (a custom field is matched by its clause names only, never by its display name or a system field's clause name; `cf[N]` counts quoted too, as `"cf[10114]"`, which Jira accepts). Saved-filter clauses (`filter`, `request`, `savedFilter`, `searchRequest` with `=`, `!=`, `in`, `not in`; by id, or by name in any letter case) are followed once every filter is read, transitively with a loop guard (`src/crawl/filter-inclusions.ts`): the including filter gets the included filter's rows written `filter = <id> -> <as written>` (one `filter = <id> -> ` per hop); the included filter's ORDER BY rows count only when the including JQL has no ORDER BY of its own (seen on the test site: an own ORDER BY replaces the included one, evidence section P2); a clause naming a filter that was not read is a warning (`filters: no filter "X" is visible to the app; ...`), which every impact report lists under "Not covered" as a gap (the stage reads as partly read; the same holds for a quick filter or sub-filter clause in the boards stage), a name several filters share follows each of them (logged) | filters, jqlFieldRefs |
| boards | two lists, both with `includePrivate=true`, merged by id: `GET /rest/agile/1.0/board` (paged; Jira's default, software boards) and `GET /rest/agile/1.0/board?projectTypeLocation=service_desk` (boards located in a JSM project, which the default list leaves out: test-site board 41). A 400/401/403/404 on the service-desk list is a warning when a service-desk project was recorded, else a log line; a resume refused there keeps the stored service-desk boards. A private board takes its name and type from its configuration. Per board `/configuration` (a 400/403/404 is a warning, and the board's other reads are skipped), `/quickfilter` and `/project` (Jira's board project list; a 400/403/404 there is a warning, and the board's projects still come from its filter's JQL as below, from an empty list). `projectIds`: when the board filter's JQL limits the projects (an AND-ed positive `project =` / `project in` clause with literal values, or an AND-ed positive `filter = N` / `filter in (...)` clause, which limits them as filter N's where clause does, followed with a loop guard: the same rule as the engine's `jqlProjectScope`; `jqlProjectSet`), Jira's list plus the projects it names (a filter naming only a deleted project gives none); when it limits none (a `filter =` clause naming a filter that was not read limits none), every recorded project plus the list; when the filter was not read, an empty list records every project (logged); when the configuration was not read, or names no filter, the board keeps Jira's list, empty when that was refused too. A board whose filter is not among the filters read (the filters stage did not return it) gets one `GET /rest/api/3/filter/{id}?overrideSharePermissions=true` per filter per invocation, and always a warning per board: a 400/403/404 says the fields its JQL names are not known; a read that works sets the board's projects from its JQL and says its fields are not in the reports. Both count as "partly read". A board located in a user's profile (configuration location type `user`) keeps no project key or id. Quick filter and sub-filter JQL are stored with user values replaced, as for filters, and go through `jql-refs.ts`; their saved-filter clauses inherit the included filter's where-clause rows (own and inherited), never its ORDER BY | boards, jqlFieldRefs (appended) |
| requestTypes | `GET /rest/servicedeskapi/servicedesk`, per desk `/requesttype` (keeps the work type and the request type groups; no group = not on the customer portal), per request type `/field`; a service-desk project whose desk the app cannot see gets a warning | requestTypes |

A 403 or 404 on a whole stage (no Jira Software, no JSM) is a warning, not a failure: the stage is `skipped` and
the page says so. That holds only for a stage's first invocation: on a resume after a checkpoint the same answer fails
the stage, keeping what was stored. A stage that recorded nothing because every item it found was refused (a 400/401/403 on each), or
because no service desk is visible to the app while a service-desk project exists, is `skipped` too
(`wasSkipped` in `src/crawl/consumer.ts`); a per-item 404 with nothing recorded (deleted during the crawl) stays `done`.
A `done` stage that could not read some items keeps those warnings, and every impact report lists them under "Not
covered" as "<Stage>: partly read: ...". A field scheme that answers 404 is left out; any other error on a scheme
fails the stage, and a request type whose form cannot be read is left out, never stored as an empty form. Exactly one of fieldSchemes and fieldConfigs runs on a site; the other is `skipped` and shown as
"not used on this site", not as a gap. Everything the app never reads (automation unless the admin imports an export, dashboards,
Confluence macros, other apps) is listed under "Not covered" on every impact report.

## The impact engine

`impactOf(snapshot, fieldId, change)` is pure. Changes: `delete`, `rename`, `removeFromScreen`, `hide` and
`narrowContext` (field-configuration sites), `removeFromFieldScheme` and `setRequiredInFieldScheme` (field-schemes
sites; both take an optional `workTypeIds`, absent = every work type). Each dependent gets an effect (`BREAKS`,
`MAY_CHANGE`, `COSMETIC`, `NONE`), its rule id, the exact finding and its consequence in plain words, a
one-line `summary` (at most 90 characters, no semicolons, no quoted Jira error text, never more than the consequence
says; built next to each consequence in `src/impact/verdicts.ts` and the change files, with the length fallbacks of
`fit` in `src/impact/summary.ts`, and kept by `onePerObject` from the worst row), and a link into Jira. There is one item per dependent object: a filter whose JQL names the field twice is one item, its
places joined in "what" (for rename the worst reference in it decides); an automation rule with several references is
one item, its parts joined and the worst part deciding; a board's filter, sub-filter, estimation and rank uses are one board item; each quick filter is its own item (it is its own control on the board, and it counts on its own in the headline)
(`onePerObject` in `src/impact/dependents.ts`, applied to every change kind; a board item says a clause its rows share
once, and "the board's filter and its sub-filter" when both say the same; when one of its rows says the board shows none
(a delete whose filter or sub-filter names the field by name), the other rows keep only what Jira's validation reports
and the restore clause, since the filter and sub-filter are AND-ed; a board item sits in the Boards group even when
its only reference is its sub-filter); request types are grouped as "Request types", not "Portal request types", since
one with no request type group is not on the customer portal; a project whose
create screen loses a required field gets only its F-26 row, which also says the field leaves the screens.

The field model comes from `fieldModelOf` (`src/impact/field-model.ts`). On a `fieldSchemes` snapshot the projects
where a field is available are the live projects of the field schemes that hold it, honouring the work types a scheme
restricts it to; contexts are ignored there (every field has a global context). On `fieldConfigurations` and
`unknown` snapshots a global context still means every project, and `removeFromScreen` follows the contexts too: a
project no context of the field covers gets a NONE row, and its required flag and validators do not count there. Where
the crawl could not tell (a company-managed project on no recorded field scheme, or a field whose contexts were not all
read), the project is kept as "may" (`availabilityIn` in `src/impact/index.ts`), and its stored values stay in the
delete headline's count. A project listed on more than one field scheme (the fieldSchemes stage warns "the app cannot
tell which one Jira uses") is "may" too, unless every scheme listing it gives the field the same work types; for the two
field-scheme changes it is in R of each scheme listing it, and a row that rests only on such projects is at most
MAY_CHANGE and ends "<KEY> is listed on more than one field scheme (...), and the crawl cannot tell which one Jira
uses, so this holds there only if it uses <S>"; its summary adds ", if <KEY> uses this scheme" (a work-type list "on
<W> issues" may be shortened to "on some work types" to fit, never words before it) and, when that does not fit,
keeps the row's own effect: a NONE row keeps "Not affected: ..." or says "Nothing stops working, whichever field scheme
<KEY> uses", a COSMETIC row says "A visible change if <KEY> uses this scheme, nothing stops working", and only a
MAY_CHANGE row (or a BREAKS row made MAY_CHANGE) may say "May change: ..." (`unsureSummary` in
`src/impact/change-scheme.ts`). The setRequiredInFieldScheme scheme row says what happens to the scheme itself, which
holds whichever scheme the project uses, so its summary stays as it is and its sentence ends "..., so what this means
for <KEY> holds only if it uses <S>"; a scheme whose only live projects are such projects counts as having a
live project, and when whether S is the last live scheme holding the field turns on one of them, the JQL rows are
MAY_CHANGE: "Whether this is the last field scheme with a live project that holds the field is unknown: ...; if it is,
...". A context row says it holds the field's options and default-value setting for option fields (select,
radio, checkbox, cascading) and its default-value setting for every other type (the crawl does not read default values,
so the row never claims one is set). `hide` and `narrowContext` on a `fieldSchemes`
snapshot (the resolver refuses them) give only NONE rows that say why. One rule gives the projects a filter, quick
filter, sub-filter or board reaches (`filterProjectIds` and `boardReachIds` in `src/impact/dependents.ts`, the project
clause read by `jqlProjectScope` in `src/impact/jql-scope.ts`): a filter reaches the projects of the boards built on it,
the projects it is shared with and the projects its AND-ed `project = X` / `project in (...)` clause names (an AND-ed
positive `filter = N` / `filter in (...)` clause limits it as filter N's own where clause does, followed with a loop
guard, since Jira runs N's query [P2]); a board reaches its location and its stored `projectIds`, except when its filter
limits no project: then its location and the projects that filter can return issues from (below), not the stored list,
which the boards stage fills with every project there. A JQL text whose where clause has no such clause (or only a negated
or OR-ed one) can return issues from every project, so it also reaches the projects where the field is available when
its where clause can match only issues that hold a value in the field (`requiresFieldValue`: an AND-ed clause on the
field with a value operator, `=`, `!=`, `in`, `not in`, `~`, `!~`, `is not EMPTY`, or `NOT F = v`; every part of an OR
must have one; a board's sub-filter or quick filter AND-ed to it counts; `filter = N` counts when N's JQL does), and
every project otherwise: `F is EMPTY`, `F = EMPTY` and `F in (EMPTY, ...)` match issues in projects whose field scheme
does not hold F (read-only on the test site, 20 Dec 2026: `Severity is EMPTY AND project in (PAPI, PDASH)` counted 3 issues,
`Severity != "S1 Critical"`, `Severity is not EMPTY` and `NOT Severity is EMPTY` with that clause 0), and so do an OR
with a clause on something else, a field named only in ORDER BY, WAS and CHANGED. That holds whether or not a board is built
on the filter. When the board's filter names no project, the crawl records every project for the board, whatever Jira's
board project list says (`src/crawl/boards.ts`; test-site board 43, whose list is empty); the board item says "its
filter does not limit the projects, so the board can show issues from every project" when that is what it reaches, and
otherwise "..., but the board matches only issues with a value in "F", so it can show issues from <keys>, where the
field is available (issues in other projects may still hold hidden values in it, which JQL still matches)". That is the
limit of the narrowing: it reads where the field is available now. Values stored in a project whose field scheme no
longer holds the field are hidden there but still match JQL (E2: `cf[10123] = Gold` kept returning SUPON-1 and SUPON-3
after Contract tier left SUPON's scheme), and the snapshot does not record them, so such a project is not in the reach,
and delete's "(any values stored in M projects)" does not count it; delete's stored-values row says so on a
field-schemes site where some company-managed project lacks the field ("the projects named are those where the field is
available; a project whose field scheme no longer holds it may still store values, hidden there (JQL still matches
them), which the snapshot does not record").

JQL that reaches the field only through a saved-filter clause (rows written `filter = <id> -> ...`) is not assessed
by the change evaluators; `inclusionItems` (`src/impact/inclusions.ts`) gives the including filter, quick filter or
sub-filter, and each board built on an including filter, one row from the row the change gives the innermost filter
(the one whose JQL writes the field). Its "what" says the filters it goes through and how the innermost one writes
the field; it never quotes Jira's validation error for the including JQL: strict validation gave no error for
`filter = 10000` while filter 10000's own JQL fails on an unknown project value, and an unknown field inside an included
filter was not tested, which the sentence says (evidence section P2). A row that rests on an included filter the change
breaks or may change is MAY_CHANGE (what the including JQL returns after a change was not tested); NONE and COSMETIC
carry over; for a rename, rows taken only by `cf[N]` are NONE F-02. The sentences are in `src/impact/verdicts.ts`. A text that also names the field itself keeps its own row too, and
`onePerObject` merges the two.

The stored-values rows link to an issue search: delete's "Issues may hold values" to `cf[N] is not EMPTY`,
`removeFromFieldScheme`'s "Issues in X may hold values" (with W: "<W> issues in X may hold values") to `project in (X)
[AND issuetype in (W)] AND cf[N] is not EMPTY`, and "Make required"'s "Issues in X without a value" (with W: "<W>
issues in X without a value", groups joined by "and") to the row's own JQL (the one `field.valueCount` counts).

Verdicts that rest on how Jira behaves after a change (delete and rename x JQL and boards, delete x workflow rules,
`ignoreContext`, `narrowContext` x JQL, `removeFromFieldScheme` x JQL, validators and Edit/Create actions, and Jira's
error texts) each live in one entry of `src/impact/verdicts.ts`, which cites the experiment that settled it in
`docs/jira-behaviour-evidence.md` (sections E1 to E7, P1 to P3). The rules applied there: what was observed beats documentation
and inference; nothing a user can see failing means not BREAKS; an error, a refused or hidden transition or an empty
board means BREAKS with Jira's own text quoted; where a verdict rests on something not
tested, the row says what was not tested; what neither an observation nor Atlassian's documentation settles is
MAY_CHANGE.

### Verdict table

The effect and rule id the engine emits for each change kind and area. This list is authoritative for the app. Rule ids
F-01 to F-32 follow one numbering of field rules, each rule written for particular changes; where the app applies a rule's
id to a change that rule was not written for, the cell says `reused`. `app rule` marks FS-01 and FS-02, the
field-scheme rules for a field scheme's required setting. For the two field-scheme changes, R is the live projects whose field
scheme is S, restricted to the work types W when the change names them.

| Change | Area | Dependent | Effect | Rule |
|---|---|---|---|---|
| delete | data | the stored values (trash for 60 days, restorable, then gone) | BREAKS | F-11 |
| delete | jql | filter or quick filter naming the field (by name in a where clause that no issue can match once Jira treats a clause on that name as unknown (AND-ed, a NOT over that one clause, or an OR group under a NOT, such as `project = APPS AND NOT (Severity = "S1 Critical" OR priority = Highest)` [P3 NOT-group probe]): search returns no issues; by name in a clause OR-ed with others (`project = APPS AND (Severity = "S1 Critical" OR priority = Highest)`), or in an AND group under a NOT, so that the text can match issues without it: a clause on that name matched no issue but the OR-ed clauses still returned theirs [P3 OR probe], and a NOT over an AND group kept the issues its other clauses ruled out [P3 NOT-group probe], so the sentence says the filter loses the issues it matched only through that clause and never that it gets none, and under a NOT over a group it says what search keeps there (`byNameClauseUse` in `src/impact/jql-scope.ts`, three-valued logic); when the clauses it can still match through are the same field's own `cf[N]` clauses (`Severity = "S1 Critical" OR cf[10114] = "S2 Major"`, or `cf[10114] is EMPTY AND (Severity = ... OR priority = Highest)`), it may keep those issues at first and later return none, since such a clause kept matching only in the 30 s after the trash [E4] and matched nothing on fields in the trash for a month [P3] (`ownIdClauseUse` 'all'); when such a `cf[N]` clause sits in the OR beside clauses on other fields, the sentence says those `cf[N]` matches may later drop out too (`ownIdClauseUse` 'some'); by `cf[N]` only: validation fails; a `~` clause by `cf[N]` still returned the stored values in the 30 s after the trash [E4], and on fields in the trash for a month every `cf[N]` clause tried matched no issue, `is EMPTY` included [P3 and the later read-only probes], so the sentence says the results may look unchanged at first and what it matched through the field may later drop out; a text whose only clauses on the field ask for a value (`cf[N] is not EMPTY`, `!= EMPTY`, `not in (EMPTY)`, `NOT cf[N] is EMPTY`: never tried on a field in the trash that held values; `onlyNotEmptyClauses` in `src/impact/jql-scope.ts`) says that this was not tested and its issues may still come back or drop out; an EMPTY clause (`cf[N] is EMPTY`, `= EMPTY`, `in (EMPTY)`, or a NOT over a clause that only asks for a value, such as `NOT cf[N] is not EMPTY`, which matched the same issues as `is EMPTY` on the test site), which on a field in the trash matched no issue [P3; seen for a field in the trash for a month, not right after a delete]: a text every match of which needs such a clause gets none, one with such a clause beside others loses the issues it matched through it (`emptyClauseUse` in `src/impact/jql-scope.ts`); in ORDER BY: validation reports "Not able to sort using field '<as written>'." and search returned the same issues sorted by the other keys only [P1]; a where clause by name with the field in ORDER BY too quotes both errors, and says nothing about the order, since search returns no issues. Jira's error names the clause unquoted and unescaped, as strict validation wrote it for `'Nonexistent zq field'`, `Nonexistent\ zq\ field` and `Nonexistent\u0020zq` (read-only, 21 Dec 2026; `writtenName` in `src/impact/jql-scope.ts`); `cf[N]` as written) | BREAKS | F-06 |
| delete, rename | jql, boards | filter, quick filter, sub-filter or board whose JQL names the field only by a name another custom field in the snapshot also answers to (one of its JQL clause names; the crawl notes that Jira resolves which one the query means): the name is expected to stay known and mean the other field once this one is in the trash or renamed, so no "does not exist" error and no "returns no issues" is claimed; which field Jira matched before was not read, so what it returns may change (not tested: no two custom fields on the test site share a name). A text that also names the field otherwise keeps its own row, with a note on the shared name (`splitSharedRefs` in `src/impact/change-delete.ts`) | MAY_CHANGE | F-06 (delete), F-01 (rename) |
| delete | jql | a board's sub-filter naming the field: its item is the board, so it follows the board rows (by name in a where clause no issue can match once the name is unknown, or by `cf[N]` where every match needs an EMPTY clause on it [P3]: the board shows none, BREAKS; by name in a clause the text can match issues without (also when only the same field's `cf[N]` clauses are left, which may later match nothing), by `cf[N]` otherwise, or only in ORDER BY: MAY_CHANGE) | BREAKS / MAY_CHANGE | F-06 |
| every change | jql, boards | a filter, quick filter or sub-filter that reaches the field only through a saved-filter clause (`filter = 10052`), and a board built on such a filter (`src/impact/inclusions.ts`): what it returns depends on the included filter; Jira's validation gave no error on it for an unknown project inside the included filter, and an unknown field there was not tested [P2]; what it returns after the change was not tested | MAY_CHANGE where the innermost filter's row is BREAKS or MAY_CHANGE, else that row's effect; rename with only `cf[N]` rows taken: NONE | the innermost filter's rule; F-02 |
| delete | boards | board built on a filter whose where clause names the field by name in a clause no issue can match without once the name is unknown (an OR group under a NOT included [P3 NOT-group probe]), or names it only by `cf[N]` and every match of which needs an EMPTY clause on it (`project = APPS AND cf[10114] is EMPTY`: an EMPTY clause on a field in the trash matched no issue [P3]) (the board shows no issues; the sentence quotes the filter's validation error, and the sort error too when its ORDER BY names the field [P1]) | BREAKS | F-06 |
| delete | boards | board built on a filter that names the field only by `cf[N]` or only in its ORDER BY (by a `cf[N]` value clause: may look unchanged at first, since a `~` clause still matched in the 30 s after the trash [E4], and the issues it shows through the field may later drop out, since on fields in the trash for a month no `cf[N]` clause matched [P3]; by `cf[N] is not EMPTY` alone: not tested, the issues may stay or drop out; an ORDER BY use may change the order [P1]; a filter with a `cf[N]` where clause counts as `cf[N]`, whatever its ORDER BY says); one whose `cf[N]` EMPTY clause sits beside other clauses, or whose clause by name the filter can match issues without (OR-ed with others [P3 OR probe], or in an AND group under a NOT [P3 NOT-group probe]), may show fewer issues (those it showed only through that clause drop out; never "shows none"); one whose clause by name is OR-ed only with the same field's `cf[N]` clauses may show those issues at first and later none (`ownIdClauseUse` 'all') | MAY_CHANGE | F-06 |
| delete | boards | board estimating or ranking with the field | BREAKS | F-13 |
| delete | workflows | post function naming the field, on a field-schemes snapshot in every project of the workflow when at least one of them has the field (its sentence says whether it also fails in a project where the field is not available was not tested) (the transition fails with Jira's 422 "...references the F field, which is in the trash..." (that wording, seen for another field)) | BREAKS | F-09 |
| delete | workflows | condition naming the field (the transition is no longer offered); on a field-schemes snapshot it names every project of the workflow, at least one of which has the field, and says whether it is also hidden in a project where the field is not available was not tested | BREAKS | F-09 |
| delete | workflows | post function or condition naming the field, on a field-schemes snapshot, in a workflow none of whose live projects has the field: the 422 and the hidden transition were seen in a project whose field scheme held the field [E4], so the row rests only on what was not tested. "Transition T may fail" / "may no longer be offered while the field is in the trash: in KEY, where the field is not available, whether it fails (its condition still passes) was not tested"; summary "T may fail while F is in the trash (not tested in KEY)" | MAY_CHANGE | F-09 |
| delete | workflows | required-field validator (it lets the transition through without a value), naming on a field-schemes snapshot only the workflow's projects where the field is available (or may be): in the others it already lets the transition through without a value [E2, E3], which the sentence says; any other validator type (not tested; a project where the field is not available is named, and what the validator checks there was not tested either) | MAY_CHANGE | F-09 |
| delete | workflows | required-field validator on a field-schemes snapshot whose every workflow project lacks the field (its field scheme does not hold it, or holds it only on work types the project lacks): it already skips the field there [E2, E3], so the delete changes nothing for it. The sentence speaks for the validator alone ("Nothing changes for this validator: ... so deleting the field does not change what this validator checks"): another rule on the same transition may still change it, and the transition's one item joins both sentences | NONE | F-09 |
| delete | workflows | any rule on the field in a workflow no live project uses: it lists only deleted projects (the crawl keeps a deleted project's id on the workflow: the test site's ct-seed-wf-* list 10000-10004), or no project at all (an inactive workflow no project or workflow scheme uses, such as a copy left after a project moved to another workflow): "no live project uses this workflow", as for a field scheme no live project uses (the empty list). Every workflow row names, counts and assesses only the workflow's live projects | NONE | F-09 |
| delete | workflows | any rule on the field in a workflow whose projects the crawl could not read (the workflows stage warned "the projects using workflow W could not be read", or dropped warnings past its cap while the workflow lists no project): the rule's own sentence, opened with "If a project uses workflow W," and closed with "which projects use workflow W could not be read"; never "is used in no project". every other change kind does the same (`ifWorkflowUsed` in `src/impact/dependents.ts`): the rule's row is the one it gets if every project the change reaches (the screen's projects, R, the projects that become required, the dropped projects, those using the configuration) used the workflow, opened with "If a project of KEYS uses workflow W," (or "If KEY uses ..."), closed with "which projects use workflow W could not be read", naming and counting no project; BREAKS becomes MAY_CHANGE, a NONE row stays NONE, and its summary carries the condition ("If a project uses this workflow, ..."). removeFromScreen's transition-screen row (the transition shows this screen) opens "If a project uses workflow W," with no keys, since the screen leaves the transition wherever the workflow runs. "could not be read" (and "projects not read" in a summary) is said only when the stage's warning names that workflow's projectUsages read; when the workflow lists no project and the stage only dropped warnings past its cap, the read may have answered "no project" (an inactive workflow), so every such row closes with what was seen instead: "workflow W lists no project, but the workflows stage did not keep all its warnings, so whether its projects were read is not known" (delete: "..., so whether its projects were read, and so whether any project runs transition T, is not known"), and its summary says "(projects not known)". A row's summary keeps its outcome under the condition: when the row's own summary is too long with it, a shorter form of the same outcome follows the condition ("If ITS uses this workflow, Reopen may leave issues without a required value"; "..., Start work is expected to ask for Customer impact"; "..., the screen of Start work now marks Severity required"), and the generic "May change if a project uses this workflow (its projects were not read)" is only the last resort | MAY_CHANGE | F-09 |
| delete | portal | request type with the field on its form (the form drops it; new requests no longer capture it) | BREAKS | F-12 |
| delete | automation | trigger on the field | BREAKS | F-07 |
| delete | automation | condition, action, branch or smart value on the field | BREAKS | F-08 |
| delete, rename | automation | a rule scoped only to projects that are not live (a project deleted after the rule was scoped, or a project of another site in an imported export): "Nothing changes: the rule is scoped only to project 10003, none of them a live project, so it runs in no live project", summary "Not affected: no live project is in this rule's scope". Every automation row names and counts only the live projects of a rule's scope; an empty scope is global | NONE | F-07 / F-08 (delete), F-02 (rename) |
| delete | screens, fieldSchemes, fieldConfigs, contexts | the field's own placements (scheme rows stay listed while the field is in the trash; contexts go to the trash with the field, and restoring them with it was not tested); a field scheme no live project uses is NONE | COSMETIC | F-10 |
| rename | jql, boards | JQL that says the name in a where clause no issue can match without it (never rewritten; validation reports the old name as unknown at once; results may look unchanged for a while, then may come back empty [E1]; when its ORDER BY says the name too, validation "likely also" reports the sort error [P1], not tested for an old name) | BREAKS | F-01 |
| rename | jql | filter or quick filter that says the name in a clause it can match issues without (OR-ed with others, or in an AND group under a NOT: `byNameClauseUse` 'some'): validation fails at once as above; once search no longer knows the old name, a clause on it is expected to act as one on an unknown name, so the sentence says it may later lose the issues it matched only through that clause, never that it returns no issues [P3 OR probe, P3 NOT-group probe; an old name was not probed in that shape] | BREAKS | F-01 |
| rename | jql, boards | a board built on such a filter, or whose sub-filter is such a text: the board may later show fewer issues, never none (only an empty board is BREAKS) | MAY_CHANGE | F-01 |
| rename | jql, boards | JQL that says the name only in its ORDER BY, its where clause naming the field by `cf[N]` or not at all (the same issues come back; the order may change; validation likely reports "Not able to sort using field '<old name>'.", seen for a trashed and a never-existing field [P1], not tested for an old name). Where its where clause already says the new name for another field (the F-16 row below), the row keeps only the sort sentence and never says "the same issues come back" | MAY_CHANGE | F-01 |
| rename | jql, boards, automation | JQL `cf[N]` or a rule referring by id | NONE | F-02 |
| rename | automation | smart value by name | BREAKS | F-03 |
| rename | automation | other reference by name: a field selector (the action fails or the rule stops); a JQL condition or lookup follows the saved-JQL evidence (validation reports the old name at once; its search may keep matching for a while, then may match no issues [E1]) | BREAKS | F-04 |
| rename | boards, workflows, portal, screens, fieldSchemes, fieldConfigs, contexts | objects that hold the field by id (a field scheme no live project uses: NONE; a context has a name of its own, such as "Default field context for <F>", which the rename is not expected to change (not tested), so its row says to rename it too when that name carries the old field name; a request type that holds the field only as a hidden preset says customers see no name for it, and that its preset value is expected to stay, not tested; a workflow validator's row adds that a custom error message on it that spells the field's name keeps the old name, since the workflows stage does not keep error messages, and its summary says such a message may still say the old name; every other rule on a transition with such a validator gets the same words, so the transition's one item never says "nothing stops working" alone) | COSMETIC | F-05 |
| rename | jql | another custom field already answers to the new name in JQL (one of its clause names, in any letter case; a display name alone never makes JQL ambiguous, as the crawl matches JQL names by clause names: custom field "Project" on the test site has only `cf[10042]` and `Project[AtlassianProject]`): one row for that field (JQL written later and smart values that say the name may mean either field, or Jira may ask for `cf[N]`; not tested, no two custom fields on the test site share a name) | MAY_CHANGE | F-16 (reused) |
| rename | jql, boards | each filter, quick filter or sub-filter whose own JQL already says the new name for that other field (as Jira reads it, unquoted and unescaped), and each board built on such a filter: "which today means <other field>; after the rename two custom fields answer to that name, and what Jira then matches (either field, or a validation error asking for cf[N]) was not tested". Rows reached only through a saved-filter clause are not followed for this | MAY_CHANGE | F-16 (reused) |
| rename | jql | a custom field that shows the new name only as its display name (no JQL clause name; no system field has the name): JQL that says it is expected to mean the renamed field, and what smart values that say it resolve to was not tested | MAY_CHANGE | F-16 (reused) |
| rename | jql | a system field has the new name or a clause name equal to it (JQL by that name means the system field; JQL must use `cf[N]`; on the test site custom field "Project" has only the clauses `cf[10042]` and `Project[AtlassianProject]`) | MAY_CHANGE | F-16 (reused) |
| removeFromScreen | screens | the screen itself (NONE when the field is not on it; when the crawl could not list which screens hold the field, a warning naming `/field/<id>/screens` or the screens stage not done, `SnapshotIndex.screensReadFor`, a screen with no row of the field gets one MAY_CHANGE row "Not known: ... so whether it is on this screen, and what removing it changes, was not checked" and nothing else) | COSMETIC | F-32 |
| removeFromScreen | screens | each project that reaches the screen through its schemes | COSMETIC | F-10 (reused) |
| removeFromScreen | screens | the same project where the field is not available, on every field model: its field scheme does not hold it (or holds it only on work types the project lacks), or (field configurations) no context of the field covers the project, so the field was never shown there | NONE | F-10 (reused) |
| removeFromScreen | screens | the same project where the crawl could not tell whether the field is available: a company-managed project on no recorded field scheme ("field availability there is unknown"), or (field configurations) the field's contexts were not all read and none read covers it | MAY_CHANGE | F-10 (reused) |
| removeFromScreen | screens | project whose create screen this is, where the field is required for every work type (or for the required ones, when this is the project's only create screen); a field-configuration requirement counts only for the issue types a context of the field covers there; this row replaces the project's F-10 row. The sentence opens with what was seen ("Jira refuses to create ... without F ("F is required.", the wording Jira gave when a REST create left out a different required field)") and then says creating through the UI "is expected to fail (the UI create form was not tested)". On a field-schemes site, when this is the project's only create screen, it adds that "integrations that read Jira's create metadata are not told about it" (E5: createmeta does not list a required field that is on no create screen), as the setRequiredInFieldScheme F-26 row does | BREAKS | F-26 (reused) |
| removeFromScreen | screens | the same, where the field is required only for some work types and the project has other create screens, or (field configurations) only some configurations of the project's scheme require it (which work type uses which configuration is not read; which work type uses which screen scheme is read by the crawl but not kept), or the field's availability there is unknown (as above), or the project is listed on more than one field scheme and they do not all give the same requirement (each scheme listing it is read, whatever the snapshot order; the row takes the requirement of the first that requires the field and ends "<KEY> is listed on more than one field scheme (...), and the crawl cannot tell which one Jira uses, so this holds there only if it uses <S>") | MAY_CHANGE | F-26 (reused) |
| removeFromScreen | workflows | required-field validator whose transition shows this screen, in the workflow's projects where the field is available (field scheme, or a context on field-configuration sites: a field no context covers is shown on no screen there, so with ignoreContext on the validator skips it [D] and with it off it already asked for a value no screen there gave; either way nothing changes there) and that have no other edit screen holding it (none: no item): issues without a value cannot complete it from Jira's screens; where the field is available only on some work types of a project, the sentence says "on <W> issues in <KEY>" (which work type uses which workflow was not read), as does every F-30 row; on a field-schemes site a REST edit can still set the field first [E5]; projects whose availability is unknown are named as "may block too" | BREAKS | F-30 |
| removeFromScreen | workflows | the same, where every such project still has another edit screen holding the field (a value can be set there first), or the only projects without one are those whose availability is unknown | MAY_CHANGE | F-30 |
| removeFromScreen | workflows | required-field validator on a transition known to have no screen, or whose recorded own screen does not hold the field, in a project the screen serves for edit where the field is available for certain and no other edit screen holds it: issues without a value can no longer get one on any Jira screen, and the validator refuses the transition without one [E0], as for a transition whose own screen loses the field; on a field-schemes site a REST edit can still set the field first [E5]; projects whose availability is unknown are named as "may block too" | BREAKS | F-30 |
| removeFromScreen | workflows | the same validator where the transition's screen was not recorded (or whether it has one), where every such project still has another edit screen holding the field, or where the only projects without one are those whose availability is unknown (the transition may block); a transition whose own screen holds the field: no item | MAY_CHANGE | F-30 |
| removeFromScreen | portal | request type with the field on its form, in a project the screen serves for create (which work type uses which screen scheme is read by the crawl but not kept) | MAY_CHANGE | F-12 (reused) |
| removeFromScreen | automation | Edit/Create issue action in a project the screen serves for edit or create, or global | MAY_CHANGE | F-31 |
| hide | fieldConfigs | the configuration (NONE when already hidden, when no project uses it, or on a field-schemes snapshot; required fields must be made optional first) | COSMETIC | F-10 (reused) |
| hide | workflows | required-field validator in a project using the configuration | MAY_CHANGE | F-09 (reused) |
| hide | portal | request type in a project using the configuration | BREAKS | F-12 (reused) |
| hide | automation | Edit/Create issue action in a project using the configuration, or global | MAY_CHANGE | F-29 |
| hide | jql, boards | each filter, quick filter or sub-filter naming the field, and each board built on such a filter (hidden fields leave the search index, Atlassian KB; not tested) | MAY_CHANGE | F-29 |
| narrowContext | contexts | the field's contexts (NONE on a field-schemes snapshot) | COSMETIC | F-10 (reused) |
| narrowContext | data | the values in each dropped project (stored, no longer shown or editable there; search is left to the JQL rows) | BREAKS | F-11 (reused) |
| narrowContext | portal | request type in a dropped project | BREAKS | F-12 (reused) |
| narrowContext | workflows | required-field validator in a dropped project: ignoreContext on (stops requiring the field) / off (documented to block issues without a value; not tested) / unreadable | MAY_CHANGE | F-09 (reused) |
| narrowContext | workflows | other condition, validator or post function in a dropped project | MAY_CHANGE | F-09 (reused) |
| narrowContext | boards | board estimating or ranking with the field whose location or board projects include a dropped project | BREAKS | F-13 (reused) |
| narrowContext | automation | Edit/Create issue action scoped to a dropped project | BREAKS | F-21 |
| narrowContext | automation | trigger, condition or smart value scoped to a dropped project; any part of a global rule | MAY_CHANGE | F-21 (reused) |
| narrowContext | jql, boards | each filter, quick filter or sub-filter naming the field, and each board built on such a filter (whether results in the dropped projects change was not tested; when no project is kept, whether the JQL still validates was not tested) | MAY_CHANGE | F-20 |
| removeFromFieldScheme | fieldSchemes | the scheme row ("last field scheme with a live project that holds it" when it is; a scheme no live project uses does not count; when R is empty it says whether no live project uses S or none of its projects has the work types). a live project the app cannot see (the fieldSchemes stage's warning `fieldSchemes: no project KEY (ID) is visible to the app, but it uses field scheme N (...)`, `SnapshotIndex.unseenSchemeUse`) makes S live for "last field scheme" and for the delete and rename rows (`schemeLiveness`: 'certain' when the project is warned under S only, 'maybe' when it is warned under several schemes or the stage dropped warnings past the cap); when R is empty and such a project uses S, or may, the scheme row says "no project the app can see uses the scheme, but a live project the app cannot see uses it (see Not covered), so what else changes is not known" and is MAY_CHANGE, summary "The field leaves the scheme, its effect on projects the app cannot see is not known"; the same for setRequiredInFieldScheme's scheme row. NONE when S does not hold the field, it is not on W, or Jira withholds REMOVE. When W covers every work type the field has in every live project of S, the field is left on none there and every row treats the change as removing the field from S (the row says so: an empty work-type list means every work type in Jira's field scheme API): no row says "on <W> issues", the stored-values link has no issuetype clause, and "Not covered" leaves out the work-type/workflow line; the headline keeps "for <W> issues", as asked, and the scheme row's sentence names W and then says these are all the work types the field has there, while its summary says the whole removal ("The field is no longer available in APPS"). With W, every row names the work types each project loses, from that project's own work types (W can hold work types only some projects of S have): 'on "Bug" issues in APPS', or 'on "Bug" issues in APPS and on "Ask a question" issues in ITS' when they differ. work-type names are quoted and joined with "and" ('for "Submit a request or incident" and "Ask a question" issues': JSM's names hold "or"), and "or" is kept only where one of them is meant ('if the request type creates "Bug" or "Task" issues') | COSMETIC | F-10 (reused) |
| removeFromFieldScheme | data | the values in each project of R (stored, not accessible until the field is added back, which brings every value back): one item, the field's values, whatever work types each project loses; where projects lose different work types its sentence, subject and link name each project's own ('on "Task" and "Story" issues in PAPI and on "Task" issues in PDASH') | BREAKS | F-11 (reused) |
| removeFromFieldScheme | screens | each project of R that reaches a screen holding the field | COSMETIC | F-10 (reused) |
| removeFromFieldScheme | jql | each filter or quick filter naming the field, while another scheme with a live project holds it (valid, still matches any values stored in the projects of R it covers: its project clause, or, when it names no project, where the field is available if it can match only issues holding a value, else every project (an `is EMPTY` clause matches anywhere); "covers only X, not R, so what it returns does not change" when its clause names none of R; "the projects of R it covers" when the clause cannot be resolved) | NONE | F-29 |
| removeFromFieldScheme | jql | each filter or quick filter naming the field, when S is the last scheme with a live project holding it (validation reports it unknown by name and by `cf[N]` [E3]; search still returned the values in the minutes watched; when its ORDER BY names the field too, validation "likely also" reports "Not able to sort using field '<as written>'." and the issues may come back in another order; one that names the field only in its ORDER BY quotes that sort error and says the where clause does not name the field, so the same issues come back, maybe in another order: search dropped a sort key Jira does not know for a trashed and a never-existing field [P1], not settled for a field in no field scheme [P3]) | BREAKS | F-29 |
| removeFromFieldScheme | jql, boards | the same rows when whether S is the last live scheme holding the field turns on a project listed on more than one field scheme ("Whether this is the last field scheme with a live project that holds the field is unknown: ...; if it is, ...") | MAY_CHANGE | F-29 |
| removeFromFieldScheme | boards | each board built on a filter naming the field, and each board whose sub-filter names it, while another scheme with a live project holds it (the board shows what its JQL returns; it names the projects of R its filter and sub-filter cover, as the jql row) | NONE | F-29 |
| removeFromFieldScheme | boards | the same boards when S is the last scheme with a live project holding it (validation fails, but search still returned the values in the minutes watched; what a board shows later was not tested; an ORDER BY on the field adds the sort clause of the jql row; a filter or sub-filter naming the field only in its ORDER BY: which issues the board shows does not depend on the field, the order may change) | MAY_CHANGE | F-29 |
| removeFromFieldScheme | boards | board estimating or ranking with the field whose location project is in R (or, with no location, whose board projects are), where the field leaves every work type it has there | BREAKS | F-13 (reused) |
| removeFromFieldScheme | boards | the same board where the field stays on other work types of its location (W given; which work types the board shows was not read) | MAY_CHANGE | F-13 (reused) |
| removeFromFieldScheme | boards | the same board, located in R, when it also shows projects outside R where the field stays available (its board projects, such as a board whose filter names no project): their issues keep the field, so only its estimates (or ranking) of issues from R may stop; what Jira does with a board whose location lacks its estimation field was not tested. With no location, the same when its board projects outside R keep the field. the same when a project it shows may keep the field: one outside R whose availability is unknown ("whether the field is available in KEY ... is unknown (why)"), or a project of R listed on another field scheme that holds the field ("KEY may use another field scheme that holds the field, and then keeps it"; counted only while the row also names a project of R known to use S). when the board is located in such a project, the location caveat stays, said as conditional ("the board is located in KEY; if KEY uses S, the location lacks the field, and what Jira does with a board whose location lacks the field was not tested"); it is left out only for a location outside R that keeps the field or whose availability is unknown | MAY_CHANGE | F-13 (reused) |
| removeFromFieldScheme | boards | board estimating or ranking with the field located in a project outside R that shows issues from projects of R (its estimates of those issues may stop; the sentence says whether the location keeps the field; which issues it shows from R was not read) | MAY_CHANGE | F-13 (reused) |
| removeFromFieldScheme | workflows | required-field validator in a workflow used by a project of R (it stops requiring the field there, whatever ignoreContext says [E2, E3: the field left the project's whole scheme]; with W, it "is expected to stop requiring" the field "on <W> issues", the summary says "may stop requiring ... (not tested)", and the sentence says the skip was seen when a field left a project's whole field scheme and a removal from some work types was not tested, and which work type uses which workflow is not read) | MAY_CHANGE | F-09 (reused) |
| removeFromFieldScheme | workflows | other condition, validator or post function on the field in a workflow of R (not tested) | MAY_CHANGE | F-09 (reused) |
| removeFromFieldScheme | portal | request type in R with the field on its form, its work type in W (MAY_CHANGE when its work type is unknown); when the field stays on other work types of the project, the sentence says "no longer available on `<work type>` issues in `<KEY>`" | BREAKS | F-12 (reused) |
| removeFromFieldScheme | automation | rule (one item per rule) with an Edit/Create issue action scoped to a project of R (Jira refuses the REST write: "Field '<id>' cannot be set. It is not on the appropriate screen, or unknown.") | BREAKS | F-21 (reused) |
| removeFromFieldScheme | automation | the same, where the project keeps the field on other work types (W given; which work types the rule acts on was not read) | MAY_CHANGE | F-21 (reused) |
| removeFromFieldScheme | automation | rule whose trigger (it may no longer fire), field-value condition or smart value (it may find no value) is scoped to a project of R; any part of a global rule. A JQL condition follows the JQL rows: it still matches any values stored there while another live scheme holds the field (a NONE part), and names a field JQL no longer knows after the last one | MAY_CHANGE | F-29 |
| setRequiredInFieldScheme (true) | fieldSchemes | the scheme row; NONE when not held, not on W, already required, or Jira withholds CHANGE_REQUIRED. When R is empty it says, as the removal's scheme row does, whether no live project uses S or none of its projects has the work types ("so nothing else changes"). With W, the scheme row (of either field-scheme change) names only the projects of R, as the data row does: a project of S that has none of W is not listed. with W, it names only the work types that change ("becomes required in S for "Bug" issues"), adds "it is already required there for "Task" issues, which stay as they are" for those of W already as asked, and lists only the projects of R that have a work type that changes (the data row's projects); when none has one, "none of the projects using S (KEYS) has those work types, so nothing else changes" and no other row. The same for setRequiredInFieldScheme (false) with "optional". the same narrowing when no W is named but S gives the field only some work types (Story Points on "Epic" and "Story" in "Default Field Scheme"): a project of S that has none of them is not in R and the scheme row (of either field-scheme change) does not list it, so the same effective change lists the same projects with or without W; a row that ends the report (not held, already as asked, not allowed) keeps the scheme's own projects | COSMETIC | FS-01 (app rule) |
| setRequiredInFieldScheme (true) | screens | project of R none of whose create screens holds the field (the sentence opens with what was seen, a REST create refused with "<F> is required." (that wording, seen for another field), and then says creating through the UI "is expected to fail (the UI create form was not tested)") | BREAKS | F-26 |
| setRequiredInFieldScheme (true) | screens | project of R whose create screens all hold the field; some do; none recorded; or the crawl could not list which screens hold the field ("whether the create screen shows it is not known"; no create screen is then said to lack it) | MAY_CHANGE | F-26 (reused) |
| setRequiredInFieldScheme (true) | data | issues in R without a value, on the work types that become required now (its summary says what may change, never only what does not: an edit may ask for a value, or no screen asks for one and a REST edit can set it, never that REST is the only way; the headline does not count it among the things that may change but adds "(and any issues without a value in M projects)" after the count of things that may change, or, when it is the only row that may change, ends "; any issues without a value in M projects now lack a required value" (with BREAKS rows) or ", but any issues without a value in M projects now lack a required value" (without); an API edit of other fields and a screenless transition still pass; where an edit screen of the project holds the field it marks it required, so an edit there may ask for a value, not tested; where none does, nothing on Jira's screens asks for it and a REST edit can still set it [E5] (other ways in, such as automation or import, were not tested); when the crawl could not list which screens hold the field, it says whether an edit screen asks for a value is not known; the JQL for the live count is the evidence; the page fetches the count) | MAY_CHANGE | F-26 (reused) |
| setRequiredInFieldScheme (true) | portal | request type on the customer portal, in R (work type in W, or any), whose form does not show the field: a REST create without a required field was refused with "<F> is required." (that wording, seen for another field), so requests raised through that form cannot supply it and are expected to be refused (the portal and email were not tested); Jira REST creates (`POST /rest/api/3/issue`) that set the field still work, and the JSM request API was not tested (MAY_CHANGE when its work type is unknown) | BREAKS | F-28 |
| setRequiredInFieldScheme (true) | portal | the same, for a request type with no request type group (customers never see its form) in a project whose create screens do not all show the field either: its own sentence names the create screens too, and says which channels use the form was not read; no portal claim. the sentence gives the form as the only reason (as the row below: "The request form of RT does not show the field, which becomes required: ..., so requests raised through that form cannot supply it and are expected to be refused"), and says what the create screens show as a clause of its own ('the create screen of ITS (...) does not show the field either, as the project's create-screen row says'), never as part of that reason. The form lacks the field whatever the create screens show (the create screen is not part of that form), so, as in the row below, what is open is whether any channel raises requests through it: summary "If a channel uses its form, its requests are expected to be refused". The create screens that lack the field are the project's own BREAKS F-26 screens row, which counts that break (was BREAKS) | MAY_CHANGE | F-28 |
| setRequiredInFieldScheme (true) | portal | the same, for a request type with no request type group in a project whose create screens all show the field. The request form does not show the field either way, so requests raised through it cannot supply it and are expected to be refused (the form itself was not tested), as for the row above; what is open is whether any channel (email, if one is set up) raises requests through that form, which was not read, so the summary puts the doubt there: "If a channel uses its form, its requests are expected to be refused". The sentence names the create screens and says a create there can still supply the field ('the create screen of ITS ("Quillbrook incident screen") shows the field, so a create there can still supply the field') | MAY_CHANGE | F-28 |
| setRequiredInFieldScheme (true) | portal | the same, for a request type with no request type group in a project for which the crawl recorded no create screen, or could not list which screens hold the field ("whether its create screens show the field was not checked") | MAY_CHANGE | F-28 |
| setRequiredInFieldScheme (true) | portal | request type in R whose form shows the field as optional (on its form, not required, not a hidden preset), its work type becoming required: the form is expected to ask for it, and requests without a value are expected to be refused (a REST create without a required field was refused; the request type form was not tested). A form that already requires the field, or supplies it as a hidden preset, gets no row | MAY_CHANGE | F-28 |
| setRequiredInFieldScheme (true) | workflows | transition whose screen holds the field, in a workflow of R (Jira's transitions metadata marks the field required there, read-only on the test site; the transition was not run); where a required-field validator on it already requires the field, the validator row below instead. The snapshot keeps a transition's screen only on its workflow rules, so transitions with no rule are a "not covered" line. When the crawl could not list which screens hold the field, every transition with a recorded screen in a workflow of R gets this row (no screen row proves the field is off it): MAY_CHANGE, its sentence says whether the screen holds the field is not known, so whether completing the transition will ask for a value is not known | MAY_CHANGE | F-26 (reused) |
| setRequiredInFieldScheme (true) | workflows | required-field validator on the field in a workflow of R (it already requires the field on its transition; when the transition's screen holds the field, "its screen now also marks the field required", seen in the transitions metadata, and the summary says so ("Start work still requires Severity, its screen now marks it required") instead of "Not affected:", which only a row with no screen change keeps; when the crawl could not list which screens hold the field, "whether its screen ... now also marks the field required is not known"; else the scheme setting adds nothing there). One row per transition: it replaces the transition-screen row | NONE | FS-01 (app rule) |
| setRequiredInFieldScheme (true) | workflows | Update field post function on the field in a workflow of R (the value it sets is not recorded: if it clears the field, the issues it moves end up without the now-required value; when only some work types become required, "the <W> issues it moves" and "(which work type uses which workflow was not read)"; the sentence then says what the projects' edit screens do, as the data row; the transition was not run) | MAY_CHANGE | F-26 (reused) |
| setRequiredInFieldScheme (true) | automation | Create issue action in R that does not set the field, when the import records them (global: MAY_CHANGE); else a "not covered" line | BREAKS | F-27 |
| setRequiredInFieldScheme (true) | jql, boards | none (the field stays available where it was, so JQL names it as before) | not listed | FS-01 (app rule) |
| setRequiredInFieldScheme (false) | fieldSchemes | the scheme row; NONE when not held, already optional, or Jira withholds CHANGE_REQUIRED; with R empty or W given, as the FS-01 row | COSMETIC | FS-02 (app rule) |
| setRequiredInFieldScheme (false) | screens | project of R some of whose create screens show the field, on the work types that stop being required (creating issues there no longer needs a value; the create screen and Jira's create metadata stop marking it required; when only some create screens show it, "which work type uses which screen scheme is read by the crawl but not kept"; when the crawl could not list which screens hold the field, one row per project of R: creating there no longer needs a value, and whether its create screens show the field is not known) | COSMETIC | FS-02 (app rule) |
| setRequiredInFieldScheme (false) | workflows | required-field validator on the field in a workflow of R (it still requires the field; when the transition's screen holds the field, the sentence adds that the screen stops marking it required, seen in the transitions metadata, but the validator still asks for a value, and the summary says so ("Start work still requires Severity, its screen stops marking it required") instead of "Not affected:"; with work types given, "stops marking the field required on `<W>` issues" and "which work type uses which workflow was not read", and no screen clause where none of those work types changes; when the crawl could not list which screens hold the field, "whether its screen ... stops marking the field required is not known") | NONE | FS-02 (app rule) |
| setRequiredInFieldScheme (false) | portal | request type in R whose form shows the field as required, its work type stopping being required: whether that flag comes from the field scheme or from the request type's own setting was not read, so the form may stop requiring the field (not tested) | MAY_CHANGE | FS-02 (app rule) |

Basis. Rows settled by controlled writes on the test site (`docs/jira-behaviour-evidence.md`; the test for each is in
`test/impact/live-evidence.test.ts`):

- E1 (rename): saved JQL is never rewritten; strict validation reports the old name at once; search kept matching one
  old name for over 15 minutes and dropped another within a minute; `cf[N]` parsed clean (F-01, F-02).
- E2 (field out of the project's scheme, still in another live project's scheme): JQL valid, counts unchanged; values
  hidden from reads and back on re-adding; REST edit and create refused with "cannot be set"; required-field
  validators pass without a value whether `ignoreContext` is true or false.
- E2d and E3: a scheme no live project uses keeps nothing known after about 15 s; a field in no such scheme fails
  validation by name and by `cf[N]` ("Field 'X' does not exist or you do not have permission to view it."), while
  search still returned its values.
- E4 and E7 (trash): JQL kept; by name returns nothing, by `cf[N]` a `~` clause still returned the values at +0 s and
  +30 s (nothing later was checked, and no other `cf[N]` clause was tried); a board on a by-name
  filter showed 0 issues; workflow rules kept unchanged; a required-field validator passed without a value, a
  condition hid its transition, an Update field post function failed with 422; screens drop the field and scheme rows
  stay; restore brings all of it back.
- P3 OR probe (a trashed and a never-existing field on the test site): a by-name clause OR-ed with others
  (`(F = x OR priority = Highest)`, `F = x OR ...`) still returned the 12 APPS issues the other clauses match; the
  AND-ed forms, `NOT F ~ x`, `F != x` and `F is EMPTY` on the unknown name returned 0.
- P3 NOT-group probe (read-only approximate counts on the test site, 21 Dec 2026, a trashed and a never-existing
  field; APPS has 12 issues, none with priority Highest): `project = APPS AND NOT (F = "x" OR priority = Highest)`
  counted 0 (and so did the `~`, `is EMPTY` and `is not EMPTY` forms on the trashed name), while `NOT priority =
  Highest` counted 12; `NOT (F = "x" AND priority = Highest)` counted 12. Search treats a clause on an unknown name as
  unknown, as in three-valued logic: unknown AND false is false, unknown OR true is true, NOT unknown is unknown, and
  an issue matches only when the whole where clause is true (`nameTruths` in `src/impact/jql-scope.ts`). So a NOT over
  an OR group holding such a clause matches nothing, and a NOT over an AND group keeps the issues the group's other
  clauses rule out.
- E5 (required in the scheme): createmeta omits a required field that is on no create screen; a create without it is
  refused with "<F> is required." (seen for one field, Contract tier, so sentences for other fields say the message
  form was seen for another field); REST create and edit set a field that is on no screen.
- E6 (contexts on a field-schemes site): Jira refuses to narrow or delete the global context (CHANGE-3019), which is
  why the resolver refuses `narrowContext` there.
- P1 (read-only probe, 20 Dec 2026, no writes; section P1 of `docs/jira-behaviour-evidence.md`): strict JQL
  validation of an ORDER BY naming a trashed field (by name or `cf[N]`) or a never-existing field reports "Not able to
  sort using field '<as written>'."; a where clause naming a trashed field reports "Field '<as written>' does not
  exist or you do not have permission to view it."; search with the trashed field in ORDER BY returned 200 and the
  same 5 issues as without it, in the order of the remaining sort keys. A renamed field's old name in ORDER BY was not
  probed, so that row is MAY_CHANGE and its sentence says Jira "likely" reports the sort error.
- P3, a read-only probe (20 Dec 2026, GET and the read POSTs only; section P3 of
  `docs/jira-behaviour-evidence.md`): search with `ORDER BY cf[99999]`, a
  never-existing name or the trashed `cf[10053]` answered 200 with APPS's 12 issues. The only fields in no field scheme on
  the test site, Design (`cf[10040]`) and Vulnerability (`cf[10041]`), answered 400 "Your query couldn't be processed. Make sure
  it's valid and try again later." on ORDER BY, but so did the same plugin's "development" field (`cf[10000]`), which
  schemes 1 and 36 hold (strict parse: "Field 'cf[10000]' does not support sorting."), so that 400 comes from the field
  type and settles nothing about an ordinary field in no scheme. Strict parse of `ORDER BY cf[10040]` gave "Not able to
  sort using field 'cf[10040]'.", the text for a sort key Jira does not know. `cf[10040] is EMPTY` and the trashed
  `cf[10053] is EMPTY` both counted 0 in APPS: an `is EMPTY` clause on a field Jira does not know matches nothing. So
  delete gives a filter, quick filter, sub-filter or board that matches only through a `cf[N]` EMPTY clause no issues
  (the board rows BREAKS); that field had been in the trash for a month, and an EMPTY clause right after a delete was
  not tested, which the sentence says.
- P2 (read-only probes, 20 Dec 2026; section P2): `filter = N` runs filter N's query (`filter = 10053` returned 10053's
  issues in 10053's order); an own ORDER BY replaces the included one; strict validation gave no error for
  `filter = N` where N's own JQL fails on an unknown project value. An unknown field inside an included filter was not
  tested, nor what an including JQL returns after a change, so those rows are MAY_CHANGE and say so.
- Read-only, 20 Dec 2026: `GET /issue/APPS-4/transitions?expand=transitions.fields`
  listed Severity as `required: true` on Start work's screen (scheme 36 requires it) and ITS issues `required: false`
  (scheme 35 does not): a transition screen follows the field scheme's required flag. `ViewWorkflow.jspa` answers 404
  ("dead link"); `ViewWorkflowSteps.jspa` and `ViewWorkflowTransition.jspa` (by workflow name) redirect to the
  workflow editor, so workflow rows link there.

The F-30 BREAKS sentence does not quote the validator's own error message (on the test site "Set the Severity before starting
work."): the workflows stage does not keep validator error messages.

Documented, not tested: `ignoreContext` on field-configuration sites (Jira's REST docs for
`system:validate-field-value`), so every `narrowContext` validator row is MAY_CHANGE and says so (the only run of an
`ignoreContext` false validator, E2e/E3 on a field-schemes site, let the transition through where the field was not
available). Not tested at all, and said so in the sentence: other validator types on delete, post
functions and conditions on `removeFromFieldScheme`, `narrowContext` x JQL, `hide` x JQL, `hide` x validators,
sorting by a renamed field's old name, restoring a field's contexts from the trash, an automation rule run (every
automation sentence ends "(an automation rule was not run)"), the JSM portal and email channels, which channels use a
request type with no group, the JSM request API (`POST /rest/servicedeskapi/request`), completing a transition whose
screen asks for a newly required field, and the UI create form (F-26 sentences quote Jira's refusal as "the wording
Jira gave when a REST create left out a different required field" and say the UI create "is expected to fail (the UI
create form was not tested)").

The headline counts every BREAKS item, one per object (the field's stored values are one object: a field-scheme removal gives one stored-values item whatever work types each project loses); "across N projects" counts the projects the broken
configuration objects reach and "(any values stored in M projects)" the projects whose stored values, if any, are
affected (the snapshot does not record whether a field holds values). A "make required" report's row for the issues
without a value is not counted among the things that may change; the headline adds "(and any issues without a value
in M projects)" after the count of things that may change instead, since the snapshot cannot tell whether any issue
lacks one (the page fetches the live count). When that row is the only one that may change, the headline ends "; any
issues without a value in M projects now lack a required value" (with BREAKS rows) or ", but any issues without a
value in M projects now lack a required value" (without): what the change itself does to them, not what Jira then
asks for, which the row's own sentence says (on a field no edit screen shows, nothing on Jira's screens asks).

On the Fields page (`fieldSummaries`), the `fieldConfigs` count slot holds, on a field-schemes site, the number of
field schemes with a live project that hold the field (`hasLiveProject` in `src/impact/index.ts`; each is a COSMETIC
row in the field's delete and rename reports, and a scheme no live project uses is listed there as NONE and not
counted); on a field-configuration site, the configurations that hide or require it. The page (`countsSummary` in `ui/src/format.ts`) and `summary.md` of `scripts/crawl-local.ts` word that slot
"field schemes" or "field configurations" by the field model.

"Not covered" lists failed and skipped stages with their reasons, except a stage skipped because the site runs the
other field model (said as "not used on this site"), done stages that could not read some items ("partly read", up to
3 warnings quoted, the rest counted; past the 50-warning cap the contexts stage lists every further field whose
contexts were not read in one line, and the screens stage every further field whose screens could not be listed, each
line counting once per field; the warnings a stage did not keep past the cap are counted apart, "N more warnings were
not kept, so other parts may not have been read either", and give the stage a line even when it kept no gap), plus what this version never reads: automation without an
import, JSM queues and SLAs, Forms (ProForma), issue layouts and notification schemes, which work type uses which screen scheme (the screens crawl reads the mapping but keeps
only the link from screen scheme to issue type screen scheme, so the line says "read, but not kept"), board swimlanes, card colours, card layout and
the detail view, dashboards and gadgets, Confluence macros, other apps and integrations. Field-schemes snapshots add the product-managed field caveat and REST
integrations; making a field required adds the unread Create issue actions line and the transition-screens line
(only transitions with a workflow rule have their screen recorded), but only when the report makes the field required
in some project (not when it stops at once: not in the scheme, already required, or Jira does not allow it); either field-scheme change limited to
some work types adds "Which work type uses which workflow (a workflow scheme's work type mapping): not read" (not for a
removal whose work types are all the field has in the scheme, which the report treats as a whole removal, and not for a
report with no workflow row, which that line would not qualify).

The page calls ten resolver methods (`src/api.ts`): `crawl.status`, `crawl.start`, `snapshot.coverage`, `fields.list`,
`field.impact` (a malformed change answers `BAD_REQUEST`, and so does removing a field from a screen it is not on, when
the screens stage finished and read that field's screens; a change of the other field model, or one the snapshot's
model cannot assess, answers `NOT_ON_THIS_SITE` with the reason), `field.options` (the field model, and the projects,
screens, field configurations, field schemes and work types the change selectors offer; the resolver adds the work
types each field scheme's projects use),
`field.valueCount` (one live `search/approximate-count`; with `requiredIn: {schemeId, workTypeIds?}` it counts the
issues without a value that the "Make required" report's data row names, its JQL built by the engine from the snapshot,
never taken from the page; before counting it checks the JQL with `POST /rest/api/3/jql/parse?validation=strict`, and
when Jira reports an error (on the test site: Rank, Organizations and the two SLA fields reject `is not EMPTY`, Approvers is
not searchable) or the check fails, the count is shown as unknown with the reason, never as 0), `automation.import`,
`automation.clear`, `site.info`.

Every method is for Jira admins only (`buildResolverDefinitions` in `src/resolver.ts`): a call with no
`context.accountId` answers `FORBIDDEN` without asking Jira; otherwise `POST /rest/api/3/permissions/check` with
`globalPermissions: ['ADMINISTER']` for that account (`jiraAdminCheck` in `src/resolver-deps.ts`) decides. Not granted,
or a 404 for the account, answers `FORBIDDEN`; any other answer from Jira is `ADMIN_CHECK_FAILED`. A grant is kept for
60 seconds per site and account; a refusal is not kept. The local runner (`buildResolverMethods`) is not gated.

## Build and deploy

From the repo root (Node and pnpm versions as the root `package.json` gives them; the Forge CLI from
`npm install -g @forge/cli`, then `forge login`):

```sh
pnpm install
pnpm typecheck
pnpm test                                      # builds static/admin (ui/src -> static/admin), then runs vitest
cd apps/first-cut
forge register "Config Truth"                  # once: gives manifest.yml an app id of your own
forge lint
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
```

`forge deploy` uploads `static/admin`, so build it before every deploy: `pnpm test` does, and `pnpm build:ui` from
the repo root builds it on its own. The admin page then sits under Jira settings, Apps, in the left column ("Config
Truth"). After a change of scopes in `manifest.yml`, run `forge install --upgrade` with the same options so the site
admin accepts them.

To run the real crawl and engine against a live site without Forge, read-only (GET, plus POST to `search/jql`,
`search/approximate-count` and `jql/parse`; `readOnlyGuard` in `src/jira/node-fetch.ts` refuses anything else),
from the repo root, with `SITE_BASE_URL`, `SITE_EMAIL` and `SITE_API_TOKEN` set in the environment (an Atlassian API
token of a Jira admin; keep it out of your shell history and out of the repo): `node apps/first-cut/scripts/crawl-local.ts
--out apps/first-cut/scripts/out/local [--all] [--budget-ms N] [--reserve-ms N] [--automation FILE]`. Always pass
`--out` with a folder git ignores, such as `scripts/out/local`: the default, `scripts/out/live`, holds the committed
test fixtures, and a run there replaces them with your site's data. It writes
the snapshot, coverage, the field list and, per field, an impact report for each change its options offer (on
field-schemes sites, per scheme holding the field, removing it and flipping its required setting). Without `--all` it
reports on a fixed set of demo fields by name. `--automation FILE` imports an automation export after the crawl, parsed
as the Automation page parses it. The output holds your site's configuration: keep it out of version control.

`scripts/seed-demo.ts` is different: it writes to Jira, which the app never does. It creates the fictional demo
configuration the tests and docs describe (projects, custom fields, contexts, screens, workflows, schemes and the admin's
project role memberships) through the REST API, with the same three environment variables. Use it only on a throwaway
development site. `--plan` (the default) prints what it would create and calls nothing, `--apply` creates it and
records every object in `scripts/out/demo-ledger.json`, and `--teardown` deletes what that ledger lists.

To look at the page without Forge: build it, serve `static/admin` with any static server, and open
`index.html?fixture=1`; the page then runs the real engine over a fixture snapshot (`ui/src/fixture-snapshot.ts`).
