# Jira behaviour evidence: controlled writes on the test site (field-schemes site)

Run: 20 Dec 2026, 03:55 to 04:40 UTC, on the test site (the test site), as the site admin. Every write went to throwaway objects made for this run and deleted at the end. No
Quillbrook object was written. Every claim below is **OBSERVED** unless it says otherwise. Responses are trimmed
(`self`, `avatarUrls`, `expand` cut). Field-scheme calls carried `X-ExperimentalApi: opt-in`.

Raw call logs (one JSON line per request: method, path, body, status, trimmed response), the ledger and the scripts
were kept locally and are not part of this repository; this file is the record.

## 0. Set-up and controls

Objects made (all deleted, section 9):

| Object | Id |
|---|---|
| Field "Vendor reference" (short text, `textsearcher`) | `customfield_10122` (VR) |
| Field "Contract tier" (select, options Gold 10082 / Silver 10083 / Bronze 10084 in global context 10251) | `customfield_10123` (CT) |
| Project "Supplier Onboarding" SUPON, company-managed software, template `gh-simplified-kanban-classic` | 10040 |
| Field scheme "Supplier onboarding field scheme" (clone of 1; Target release date `customfield_10118` taken out of the clone; VR and CT added); SUPON moved onto it | 37 |
| Field scheme "Supplier archive field scheme" (E2/E3 only) | 38 |
| Project "Facilities Requests" FACRQ, business, on scheme 38 (E2 only) | 10041 |
| Screen "Supplier onboarding screen" (summary, issuetype, description, assignee, VR, CT), tab 10069; screen scheme 10060 (default -> 10066); issue type screen scheme 10046 -> SUPON | 10066 |
| Workflow "Supplier onboarding workflow" + workflow scheme 10043 -> SUPON | `0bb57a3a-11d8-4c88-8706-fb751e2d53aa` |
| Issues SUPON-1..6 (and SUPON-7, SUPON-8 made in E5) | 10249..10256 |
| Filters 10058 "Vendor contracts in review" `project = SUPON AND "Vendor reference" is not EMPTY ORDER BY created DESC`; 10059 "Supplier references on file" `project = SUPON AND cf[10122] ~ "VND*" ...`; 10060 "Gold tier suppliers" `project = SUPON AND "Contract tier" = Gold ...`; 10061 "Gold and Silver tier suppliers" `project = SUPON AND cf[10123] in (Gold, Silver) ...` | |
| Board "Supplier contracts board" (kanban, filter 10058, location SUPON) | 45 |

Jira also made, with the projects (found by comparing with a before-inventory; all deleted): board 44 "SUPON board" and
its filter 10057; screens 10063-10065, 10067; screen schemes 10057-10059, 10061; issue type screen schemes 10045,
10047; issue type schemes 10252, 10253; workflows "Software Simplified Workflow for Project SUPON", "FACRQ: Task
Management Workflow"; workflow schemes 10042, 10044.

Workflow transitions (rules sent to `POST /rest/api/3/workflows/create`, validation `{"errors":[]}`):

| Transition | From -> to | Rule |
|---|---|---|
| Pick up (11) | To Do -> In Progress | none |
| Start review (21) | To Do -> In Progress | validator `system:validate-field-value` `{"ruleType":"fieldRequired","fieldsRequired":"customfield_10123","ignoreContext":"true","errorMessage":"Choose the Contract tier before starting the review."}` |
| Approve (31) | In Progress -> Done | same validator on CT with `"ignoreContext":"false"`, message "Choose the Contract tier before approval." |
| Submit to legal (41) | In Progress -> Done | same validator on VR, `ignoreContext` true, "Enter the Vendor reference before sending to legal." |
| Pause (51) | In Progress -> To Do | none |
| Reopen (61) | Done -> To Do | post function `system:update-field` `{"field":"customfield_10122","value":"","mode":"replace"}` (read back with `"mode":""`) |
| Escalate to procurement (71) | To Do -> In Progress | condition `system:check-field-value` `{"fieldId":"customfield_10122","fieldValue":"[\"VND-HOLD\"]","comparator":"!=","comparisonType":"STRING"}` |
| Return to queue (81) | Done -> To Do | none |

Issue values: SUPON-1 Gold/VND-1042, -2 Silver/VND-2210, -3 Gold/VND-3307, -4 Bronze/VND-4415, -5 no tier/VND-5120,
-6 no tier/no reference.

Controls with both fields in scheme 37 (E0):

- Validators enforce: `POST /issue/SUPON-5/transitions` Start review (no CT) -> **400**
  `{"errorMessages":["Choose the Contract tier before starting the review."]}`; Approve on SUPON-6 -> **400**
  `["Choose the Contract tier before approval."]`; Submit to legal on SUPON-6 -> **400**
  `["Enter the Vendor reference before sending to legal."]`. With a value: Start review on SUPON-3/-4 -> 204, Approve
  on SUPON-4 -> 204.
- Condition: "Escalate to procurement" is offered on SUPON-1 and SUPON-5 (VR set, not VND-HOLD).
- Counts (`POST /rest/api/3/search/approximate-count`): `"Contract tier" = Gold` 2, `cf[10123] = Gold` 2,
  `cf[10123] is EMPTY` 2, `"Contract tier" is not EMPTY` 4, `"Vendor reference" is not EMPTY` 5, `cf[10122] ~ "VND*"` 5,
  `cf[10122] is EMPTY` 1 (all with `project = SUPON AND`). `POST /rest/api/3/jql/parse?validation=strict` on all of
  them: no errors. Board 45 issues: `total: 5`.

**Control that matters for every section below (OBSERVED, e1b):** a field name that never existed does not make search
fail. `approximate-count` with `project = SUPON AND "Purchase order code" is not EMPTY` -> 200 `{"count":0}`;
`POST /search/jql` -> 200 `{"issues":[],"isLast":true}`. Only `jql/parse?validation=strict` reports it:
`"Field 'Purchase order code' does not exist or you do not have permission to view it."`. So a "broken" saved filter is
silent at run time: it returns no issues, not an error. And `GET /rest/api/3/search` is gone: 410 "The requested API has
been removed. Please migrate to the /rest/api/3/search/jql API."

## E1. Rename

Requests: `PUT /rest/api/3/field/customfield_10122 {"name":"Supplier reference"}` -> 204. Then per filter
`GET /rest/api/3/filter/{id}?expand=jql`, `jql/parse?validation=strict` with each saved JQL, `approximate-count` with
each, `GET /rest/agile/1.0/board/45/issue`, `GET /rest/agile/1.0/board/45/configuration`. Repeated at +45 s; renamed
back.

- Saved JQL is **kept verbatim, not rewritten**: 10058 still reads
  `project = SUPON AND "Vendor reference" is not EMPTY ORDER BY created DESC` at +0 s, +45 s and +600 s (e1b).
  `GET /rest/api/3/field` gives `clauseNames ["cf[10122]","Supplier reference[Short text]","Supplier reference"]`.
- Strict validation fails at once for the old name:
  `{"query":"project = SUPON AND \"Vendor reference\" is not EMPTY ORDER BY created DESC","errors":["Field 'Vendor reference' does not exist or you do not have permission to view it."]}`.
  The `cf[10122]` filter and the CT filters parse clean.
- **But search kept matching the old name.** `approximate-count` with the saved by-name JQL -> `{"count":5}` at +0 s,
  +45 s, +120 s, +300 s, +600 s; `POST` and `GET /search/jql` returned the 5 issues; board 45 (on filter 10058) kept
  `total: 5`. The new name also matched (5).
- The old-name match is not tied to the issue index: after the rename, editing SUPON-2's value to VND-2211 (e1d),
  `"Vendor reference" ~ "VND-2211"` -> 1 and `"Supplier reference" ~ "VND-2211"` -> 1.
- It is not reliable either (e1c, e1e, e1f), so do not depend on it:
  - after renaming back to "Vendor reference", the interim name `"Supplier reference" is not EMPTY` -> **0** (16 s later);
  - renames Vendor reference -> Supplier reference -> Supplier code: counts by "Vendor reference" 5, "Supplier reference"
    **0**, "Supplier code" 5; after renaming back to Vendor reference, "Supplier code" still 5, and still **5 after 900 s
    unused** (e1f). Strict validation reported both former names as unknown every time.
- Renamed back: filters read as before, parse clean, counts as E0.

**Conclusion (OBSERVED):** a rename never rewrites saved JQL; JQL that says the old name fails strict validation at
once ("Field '<old name>' does not exist or you do not have permission to view it."), while Jira's search may keep
returning results for some former names for at least 15 minutes and drops others within a minute. `cf[N]` JQL is
unaffected.

## E2. Remove from the project's field scheme (field still in a scheme of another live project)

E2a (CT moved to scheme 38 while 38 had **no** project) turned out to be the E3 case after a lag of about 15 s (see E2d),
so the clean E2 run is E2e: FACRQ on scheme 38, CT into 38, then
`DELETE /rest/api/3/config/fieldschemes/fields {"customfield_10123":{"schemeIds":[37]}}` ->
200 `{"results":[{"fieldId":"customfield_10123","schemeId":37,"success":true}]}`. Checks ran 45 s later.

| Check | Result |
|---|---|
| `GET /config/fieldschemes/37/fields/customfield_10123/parameters` | 404 `"Field with ID customfield_10123 is not associated with scheme ID 37"` |
| `GET /rest/api/3/field` | CT listed, `clauseNames ["cf[10123]","Contract tier","Contract tier[Dropdown]"]`; in `jql/autocompletedata` |
| `GET /projects/fields?projectId=10040&workTypeId=10012&fieldId=customfield_10123` | CT not returned |
| `jql/parse?validation=strict` on `"Contract tier" = Gold`, `cf[10123] = Gold`, `cf[10123] is EMPTY` | no errors |
| Counts in SUPON | `"Contract tier" = Gold` **2**, `cf[10123] = Gold` **2**, `cf[10123] is EMPTY` 2, `is not EMPTY` 4: **unchanged** from E0, and the same 30 s later. `search/jql cf[10123] = Gold` returns SUPON-3 and SUPON-1 |
| `GET /issue/SUPON-1?fields=summary,customfield_10123` | `{"fields":{"summary":"..."}}`: the value is **not returned**; `fields=*all` has no `customfield_10123` key |
| editmeta SUPON-1, createmeta SUPON Task | CT absent from both |
| Start review (validator, `ignoreContext` **true**) on SUPON-1 (value stored) and SUPON-5 (no value) | **204, 204: both pass** (SUPON-5 was blocked in E0) |
| Approve (validator, `ignoreContext` **false**) on SUPON-3 (value) and SUPON-6 (no value) | **204, 204: both pass** (SUPON-6 was blocked in E0) |
| `PUT /issue/SUPON-2 {"fields":{"customfield_10123":{"value":"Bronze"}}}` | 400 `{"errors":{"customfield_10123":"Field 'customfield_10123' cannot be set. It is not on the appropriate screen, or unknown."}}` (CT was still on screen 10066) |
| same with `?overrideScreenSecurity=true` | 403 `"Connect app users with \"admin\" permission and Forge apps acting on behalf of users with ADMINISTER permission can override screen security."` |
| `PUT /issue/SUPON-2` summary only | 204 |
| `POST /issue` in SUPON with CT | 400, same "cannot be set" message |

Re-added (`PUT /config/fieldschemes/fields {"customfield_10123":[{"schemeIds":[37]}]}`, 200): after 30 s every value is
back on its issue (SUPON-1 Gold, -2 Silver, -3 Gold, -4 Bronze; -5, -6 none), counts 2 / 2 / 2 / 4 as before.

**Conclusion (OBSERVED):** after F leaves a project's scheme while another live project's scheme holds it, JQL stays
valid and **still matches the stored values in the project** (counts unchanged), the values are hidden from issue reads,
edit and create, REST writes are refused with "cannot be set. It is not on the appropriate screen, or unknown.", and
required-field validators on F **stop blocking** in that project whatever `ignoreContext` says. Re-adding brings every
value back.

## E2d. Propagation lag (needed to read E2 and E3)

Probing every 15 s after a membership change (`GET /field`, `jql/autocompletedata`, `/projects/fields`, createmeta,
strict parse of `cf[10123] = Gold`):

- CT moved from 37 to 38 (38 had no project): at +0 s `/field true | autocomplete true | projects/fields true |
  createmeta false | parse ok true`; from +16 s to +315 s: all **false**, parse errors.
- Back to 37: at +0 s all false except createmeta true; at +16 s all true.
- `/projects/fields` `isRequired` lagged too (E5: still `false` right after making CT required, still `true` after making
  it optional again).

**Conclusion (OBSERVED):** a scheme that **no live project uses does not keep a field known**: after about 15 s the
field behaves as if it were in no scheme. createmeta follows at once; `/field`, autocomplete, strict validation and
`/projects/fields` follow within about 15 s.

## E3. Field in no field scheme

`DELETE /config/fieldschemes/fields {"customfield_10123":{"schemeIds":[38]}}` -> 200 (CT then in no scheme; checked by
listing every scheme's `/fields?fieldId=customfield_10123`).

| Check | Result |
|---|---|
| `GET /rest/api/3/field` | CT **absent**; absent from `jql/autocompletedata` `visibleFieldNames` |
| `GET /rest/api/3/field/search?type=custom&id=customfield_10123` | still listed |
| `jql/parse?validation=strict` | `"Field 'Contract tier' does not exist or you do not have permission to view it."` for `"Contract tier" = Gold` (with and without the project clause); `"Field 'cf[10123]' does not exist or you do not have permission to view it."` for `cf[10123] = Gold` and `cf[10123] is EMPTY` |
| `approximate-count` | still `"Contract tier" = Gold` 2, `cf[10123] = Gold` 2, `is EMPTY` 2, `is not EMPTY` 4 (also at +30 s); `search/jql cf[10123] = Gold` returns SUPON-3, SUPON-1 |
| Issue read, editmeta, createmeta, edit, create | as E2 (value hidden; "cannot be set" 400) |
| Validators (both `ignoreContext` values, with and without a value) | 204 for all four (these ran 4-6 s after the change, when createmeta already reflected it) |

**Conclusion (OBSERVED):** a field in no scheme (or only in schemes no live project uses) is unknown to JQL validation by
name **and** by `cf[N]`, and leaves `GET /field` and autocomplete, yet search still returned its stored values in the
minutes we watched.

## E4. Trash (and restore)

`POST /rest/api/3/field/customfield_10122/trash` -> 200 (no body). Before trashing, SUPON-4 was moved to Done (Approve).

| Check (at +0 s and +30 s, same answers) | Result |
|---|---|
| `field/search?type=custom&id=...` / `field/search/trashed?id=...` / `GET /field` | not listed / listed / absent |
| scheme 37 row | kept, **without `allowedOperations`**: `{"fieldId":"customfield_10122","parameters":{"isRequired":false,...}}` |
| screen 10066 tab fields | VR **gone** from the list (back after restore) |
| Saved filters 10058 / 10059 | JQL **kept verbatim** |
| `jql/parse?validation=strict` | `"Field 'Vendor reference' does not exist or you do not have permission to view it."`; `"Field 'cf[10122]' does not exist or you do not have permission to view it."` |
| `approximate-count`, saved JQL | by name (10058) **0**; by `cf[10122]` (10059) **5** |
| `search/jql` | by name `{"issues":[]}`; by `cf[10122]` returns the 5 issues |
| Board 45 (on the by-name filter) | `{"total":0,"issues":[]}`; its configuration still names filter 10058 |
| `GET /issue/SUPON-1?fields=summary,customfield_10122` | value not returned |
| Workflow (`POST /rest/api/3/workflows {"workflowIds":[...]}`) | every rule **unchanged**: Submit to legal validator `fieldsRequired: customfield_10122`, Reopen post function `field: customfield_10122`, Escalate condition `fieldId: customfield_10122` |
| Submit to legal (validator on VR) on SUPON-3 (value) and SUPON-6 (no value) | **204, 204: the validator no longer blocks** |
| Escalate to procurement (condition on VR) on SUPON-1 | **not offered** (open transitions: Pick up, Start review) |
| Reopen (post function clearing VR) on SUPON-4 — E7 | **422** `{"errorMessages":["We can't perform this action because a rule in this work item's workflow references the Vendor reference field, which is in the trash. Ask your Jira admin to restore the field or remove the rule from the workflow."]}`; SUPON-4 stays Done |

`POST /rest/api/3/field/customfield_10122/restore` -> 200. At +0 s: field listed, scheme row with `allowedOperations`
again, screen 10066 lists VR again, values back on issues, by-name count 5, board 45 `total: 5`; `GET /field` and strict
validation still failed at +0 s and were clean at +30 s. Workflow rules unchanged throughout. Permanent deletion at
teardown: `DELETE /rest/api/3/field/{id}` -> 303, task `COMPLETE "The custom field was successfully deleted."`.

**Conclusion (OBSERVED):** trashing keeps saved JQL and workflow rules as they are; JQL by name returns nothing (silently)
and fails validation, JQL by `cf[N]` fails validation but still returned the stored values (a `~` clause, checked at
+0 s and +30 s only; for fields trashed a month earlier see P3b); a board on a by-name filter
empties; the field drops off screens; a required-field validator on it stops blocking, a condition on it hides its
transition, and a post function on it makes the transition fail with 422. Restore brings all of it back.

## E5. Required in the scheme but not on the create screen

`DELETE /rest/api/3/screens/10066/tabs/10069/fields/customfield_10123` -> 204, then
`PUT /config/fieldschemes/fields/parameters {"customfield_10123":[{"schemeIds":[37],"parameters":{"isRequired":true}}]}` ->
200; parameters read back `isRequired: true`.

| Check | Required, **off** the screen | Required, **on** the screen |
|---|---|---|
| createmeta SUPON Task | CT **absent** (not listed at all, so not shown as required) | `customfield_10123:REQ` |
| editmeta SUPON-5 | absent | `required: true` |
| `POST /issue` without CT | **400** `{"errorMessages":["Contract tier: Contract tier is required."],"errors":{"customfield_10123":"Contract tier is required."}}` | 400, same message |
| `POST /issue` with CT | **201** (SUPON-7): REST create sets a field that is on no screen | not re-tested |
| `PUT /issue` setting CT | **204** (SUPON-5 got Bronze; again 60 s after the screen change on SUPON-2, E5b) | |
| `PUT /issue` summary only, issue with no CT | 204 | 204 (SUPON-6, E5b) |
| screenless transition, issue with no CT | Pick up 204 | Return to queue 204 (E5b) |

Then CT back on the screen and `isRequired: false`.

**Conclusion (OBSERVED):** with F required in the project's scheme and off the create screen, createmeta does not list F
and every create without F is refused with "<F>: <F> is required."; REST create and edit can still set F although no
screen holds it (screens did not gate REST writes of a field the project's scheme required; a field the scheme holds as
optional was not tried). Existing issues without a value
are not blocked by a REST edit of other fields or by a screenless transition.

## E6. Contexts on a field-schemes site

| Request | Result |
|---|---|
| `POST /rest/api/3/field/customfield_10123/context {"name":"Supplier onboarding tiers","projectIds":["10040"],"issueTypeIds":[]}` | **201** `{"id":"10255",...,"projectIds":["10040"]}`; options Platinum, Gold added (200) |
| createmeta / editmeta in SUPON after that | CT present, `allowedValues ["Platinum","Gold"]` instead of `["Gold","Silver","Bronze"]`; SUPON-1 still returns its global-context Gold (option 10082); `"Contract tier" = Gold` still 2 |
| `PUT .../context/10251` (global) new name and description | **204** (and back, 204) |
| `PUT .../context/10251/project {"projectIds":[10040]}` (make the global context project-specific) | **400** `["The global context cannot be made non-global. See https://developer.atlassian.com/changelog/#CHANGE-3019","Conflict between context 10251 and context 10255: both cover projects [10040] for all issue types."]` |
| `DELETE .../context/10251` (global) | **400** `["The global context cannot be deleted. See https://developer.atlassian.com/changelog/#CHANGE-3019"]` |
| CT removed from scheme 37 while context 10255 still names SUPON | createmeta and editmeta: CT **absent**; issue read: no value. The context does not make the field available |
| `DELETE .../context/10255` | 204; options back to Gold, Silver, Bronze |

**Conclusion (OBSERVED):** Jira refuses to narrow or delete a field's global context (400, CHANGE-3019). Project-specific
contexts can still be made and still change the options a project offers, but they do not make a field available where
the project's field scheme lacks it.

## E7. Post function that clears a trashed field

Covered in E4: the Reopen transition, whose post function sets VR to empty, answered **422** with the message quoted
there while VR was in the trash; the workflow kept the rule unchanged; after restore the rule was there as before.

## P1. ORDER BY a trashed or unknown field (read-only probe, 20 Dec 2026)

No writes. Every call was a GET or a POST to `/rest/api/3/jql/parse?validation=strict`, `/search/jql` or
`/search/approximate-count`, with a read-only guard. The trashed field was `customfield_10053`
(one of the 20 fields in the custom-field trash on the test site). The probe scripts and raw output were kept locally (not in the repo).

| Query (strict parse) | Errors |
|---|---|
| `project = APPS ORDER BY "<trashed name>" ASC` | `Not able to sort using field '<trashed name>'.` |
| `project = APPS ORDER BY cf[10053] ASC` | `Not able to sort using field 'cf[10053]'.` |
| `project = APPS ORDER BY "Nonexistent zq field" ASC` | `Not able to sort using field 'Nonexistent zq field'.` |
| `project = APPS AND "<trashed name>" is EMPTY` | `Field '<trashed name>' does not exist or you do not have permission to view it.` |
| filter 10053's where clause, `ORDER BY "<trashed name>" ASC, created DESC` (also with `cf[10053]`) | `Not able to sort using field '<as written>'.` |
| filter 10053's where clause, `ORDER BY created DESC` or `ORDER BY Severity ASC, created DESC` | none |

Search (`POST /search/jql`) on filter 10053's where clause: with the trashed field first in ORDER BY (by name or by
`cf[N]`), 200 and ITS-6, ITS-3, ITS-1, APPS-4, APPS-1, the same issues in the same order as with `ORDER BY created DESC`
alone; `ORDER BY Severity ASC, created DESC` gives the same five in another order. Approximate count 5 in every case.

**Conclusion (OBSERVED):** a sort key naming a trashed or unknown field fails strict validation with "Not able to sort
using field '<as written>'.", whatever the form; search ignores that key and sorts by the remaining ones. The where
clause error stays "Field '<as written>' does not exist or you do not have permission to view it.". Sorting by a
renamed field's old name was not tested (it would need a rename, which is a write).

## P2. Saved-filter clauses: `filter = N` (read-only probes, 20 Dec 2026)

No writes. Two probes, each with a read-only guard (GET, and POST to `/rest/api/3/jql/parse?validation=strict` and
`/search/jql` only). Both gave the same answers (scripts and raw output were kept locally, not in the repo).

| Query | Result |
|---|---|
| strict parse of `filter = 10052`, `filter = "Open S1 incidents"`, `filter in (10052, 10053)`, `request = 10052`, `savedFilter = 10052`, `searchRequest = 10052` | no errors |
| strict parse of `filter = 10099` (no such filter) | `A value with ID '10099' does not exist for the field 'filter'.` |
| search `filter = 10052` | ITS-3, APPS-7, APPS-1: the same issues as filter 10052's own JQL |
| search `filter = 10053` | ITS-3, APPS-1, ITS-6, ITS-1, APPS-4: 10053's issues in 10053's own order (`ORDER BY Severity ASC, created DESC`) |
| search `filter = 10053 ORDER BY created DESC` | ITS-6, ITS-3, ITS-1, APPS-4, APPS-1: the own ORDER BY replaces the included one |
| strict parse of each of the 15 filters' own JQL, then of `filter = <id>` | filters 10000, 10001, 10002, 10005-10008 fail on their own (`The value 'CTSSW' does not exist for the field 'project'.` and the like, a deleted project); `filter = <id>` gives **no error** for every one of them. No filter on the test site fails on an unknown field |

**Conclusion (OBSERVED):** Jira runs an included filter's query inside the including JQL; an ORDER BY of the including
JQL replaces the included one's; strict validation of the including JQL did not report the included filter's own
error, seen only for an unknown project value. **Not tested:** an unknown field inside an included filter (what delete,
rename and the last field-scheme removal cause; no filter names one, and making one is a write), and what an including
JQL returns after a change to the field.

## P3. ORDER BY and `is EMPTY` on fields Jira does not know, and on fields in no field scheme (read-only probe, 20 Dec 2026)

No writes. Every call was a GET or a POST to `/rest/api/3/jql/parse?validation=strict`, `/search/jql` or
`/search/approximate-count`, with a read-only guard. The probe scripts and raw output were kept locally (not in the repo). Fields:
Design `cf[10040]` (in no field scheme; jira-development-integration-plugin, locked), "development" `cf[10000]` (the
same plugin, held by schemes 1 and 36), Severity `cf[10114]`, Flagged `cf[10021]` (an ordinary held field), the
trashed `cf[10053]` and the never-existing `cf[99999]`. Each query started `project = APPS`.

| Query | Strict parse | Search | Approximate count |
|---|---|---|---|
| `ORDER BY cf[10021] ASC, created DESC` and `ORDER BY cf[10114] ...` | no errors | 200, 12 issues | 12 |
| `ORDER BY cf[99999] ...`, `ORDER BY "Nonexistent zq field" ...`, `ORDER BY cf[10053] ...` | `Not able to sort using field '<as written>'.` | 200, 12 issues, in `created DESC` order | 12 |
| `ORDER BY cf[10040] ...` (Design, in no scheme) | `Not able to sort using field 'cf[10040]'.` | **400** `Your query couldn't be processed. Make sure it's valid and try again later.` | 12 |
| `ORDER BY cf[10000] ...` and `ORDER BY development ...` (held by schemes 1 and 36) | `Field '<as written>' does not support sorting.` | **400**, same message | 12 |
| `AND cf[10114] is not EMPTY ORDER BY cf[10040] ASC` | `Not able to sort using field 'cf[10040]'.` | **400**, same message | 12 |
| `AND cf[10040] is EMPTY` / `is not EMPTY` | `Field 'cf[10040]' does not exist or you do not have permission to view it.` | 200, 0 issues | 0 |
| `AND cf[10053] is EMPTY` (trashed) | `Field 'cf[10053]' does not exist ...` | 200, 0 issues | 0 |
| `AND cf[10000] is EMPTY` / `is not EMPTY` | `Available properties are "development[commits]", ...` | 400 | 400 |

**Conclusion (OBSERVED):** search drops a sort key for a trashed or never-existing field and sorts by the rest (as in
P1). The 400 on ORDER BY Design cannot be put down to "in no field scheme": the same plugin's field that live schemes
hold gives the same 400, so it comes from the field type. Design and Vulnerability are the only fields in no scheme on
the test site, so how search treats an ORDINARY field in no scheme is **not settled**. An `is EMPTY` clause on a field Jira
does not know (the trashed `cf[10053]`, and Design) matches no issue: `is EMPTY` does not return every issue there.
`is not EMPTY` matching no issue was seen on Design only; whether it matches the stored values of a field in the trash
was not shown here (see P3b).

## P3b. `cf[N]` clauses on fields in the trash for a month (read-only probes, 20 Dec 2026)

No writes (GET, and POST to `/jql/parse`, `/search/jql`, `/search/approximate-count` only, with a
read-only guard). The probe scripts and raw output were kept locally (not in the repo).

| Query (site-wide, no project clause) | Search and approximate count |
|---|---|
| `cf[N] is EMPTY` and `cf[N] is not EMPTY`, for each of the 20 fields in the trash (all trashed 22 Nov 2026) | 200, **0** issues for every one |
| value clauses on trashed fields: `~ "a*"` (5 text fields), `>= -999999999` (2 number fields), a date range (1 date field) | 200, **0** |
| controls: `cf[10114] is not EMPTY` / `is EMPTY` (Severity, live) ; `project = APPS` | 19 / 4 ; 12 |

**Conclusion (OBSERVED):** on fields in the trash for about a month, every `cf[N]` clause tried matched no issue,
`is EMPTY` included (a live field's `is EMPTY` matches the issues without a value, as the control shows). Whether any
issue still held values of those fields was **not shown**: the ct-seed projects they were made for are deleted. With
E4 (a `~` clause by `cf[N]` still matched at +0 s and +30 s), what search does by `cf[N]` between 30 s and a month
after a trash, and what `is not EMPTY` does on a trashed field that still holds values, is **not settled**.

## P3c. A clause on an unknown name under NOT (read-only probe, 21 Dec 2026)

No writes: approximate counts and strict parses only, with a read-only guard. The probe scripts and raw output were kept locally (not in the repo). Names: the never-existing "Nonexistent zq field" and the
trashed "ct-seed-affected-services". APPS has 12 issues, none with priority Highest.

| Query (each starts `project = APPS AND`) | Approximate count |
|---|---|
| (nothing more) / `NOT priority = Highest` | 12 / 12 |
| `priority = Highest` | 0 |
| `NOT ("Nonexistent zq field" = "x" OR priority = Highest)` | 0 |
| `NOT ("Nonexistent zq field" = "x" AND priority = Highest)` | 12 |
| `("Nonexistent zq field" = "x" OR priority = Highest)` | 0 |
| `NOT "Nonexistent zq field" = "x"` | 0 |
| `NOT ("ct-seed-affected-services" ~ "a*" OR priority = Highest)`, the `is EMPTY` form, and `NOT (priority = Highest OR "ct-seed-affected-services" is not EMPTY)` | 0 |
| `NOT ("ct-seed-affected-services" ~ "a*" AND priority = Highest)` | 12 |
| `NOT (Severity = "S1 Critical" OR priority = Highest)` / `NOT (Severity = "S1 Critical" AND priority = Highest)` (known field, control) | 10 / 12 |

Strict parse names the unknown field in each (`Field '<name>' does not exist or you do not have permission to view
it.`).

**Conclusion (OBSERVED):** search treats a clause on a name it does not know as unknown, as in three-valued logic:
unknown AND false is false, unknown OR true is true, NOT unknown is unknown, and an issue matches only when the whole
where clause is true. A NOT over an OR group holding such a clause matches nothing; a NOT over an AND group keeps the
issues the group's other clauses rule out. The engine follows this in `nameTruths` (`src/impact/jql-scope.ts`); the
README cites it as "P3 NOT-group probe".

## P4. Bracketed clause heads and reserved-word project keys (read-only probes, 22 Dec 2026)

No writes: approximate counts and strict parses only, with a read-only guard. The custom field
`customfield_10042` (an Atlassian Project field) lists the clause names `cf[10042]` and `Project[AtlassianProject]`;
the system field `project` lists `project` and `spaceJira`. No issue holds a value in `customfield_10042`.

| Query | Approximate count |
|---|---|
| `Project[AtlassianProject] = PAPI` | 2 (PAPI's issues) |
| `Project[AtlassianProject] in (APPS, ITS)` / `"Project"[AtlassianProject] in (APPS, ITS)` | 20 / 20 |
| `"Project"[AtlassianProject] = APPS` | 12 (APPS's issues) |
| `Project[AtlassianProject] is not EMPTY` / `"Project"[AtlassianProject] is not EMPTY` | 23 / 23 (every issue) |
| `"Project[AtlassianProject]" = PAPI` / `"Project[AtlassianProject]" is not EMPTY` | 0 / 0 |
| `cf[10042] is not EMPTY` | 0 |

No strict-parse error on any of these; `jql/parse` gives `"Project"[AtlassianProject]` the same structure as the
unquoted form.

A strict parse of `project in (GO, PDASH)` answers "Error in the JQL Query: 'GO' is a reserved JQL word. You must
surround it in quotation marks to use it in a query. (line 1, character 13)"; the quoted `project in ("GO", "PDASH")`
reports only "The value 'GO' does not exist for the field 'project'." (the site has no project GO). With quoted keys,
`project in ("PAPI", "PDASH") AND cf[10118] is EMPTY` parses clean and counts 3, and `project in ("ITS") AND cf[10114] is
EMPTY` parses clean and counts 1.

**Conclusion (OBSERVED):** a `name[key]` whose bracket is outside the quotes, quoted name or not, is the clause
`name`, even when a custom field lists the whole bracketed name; only the whole quoted `"name[key]"` reaches that
custom field. The crawl (`refsOf`, `jqlProjectSet` in `src/crawl/jql-refs.ts`) and the engine (`headIs`,
`systemBracketHead` in `src/impact/jql-scope.ts`) read it so.

Bare keys that look like JQL words (strict parses of `project in (APPS, <key>)`, 22 Dec 2026):

| Bare value | Strict parse |
|---|---|
| `GO` | "'GO' is a reserved JQL word. You must surround it in quotation marks to use it in a query." |
| `IS`, `and` | "Expecting either a value, list or function but got 'IS'." (the same for `and`) |
| `DURING` | "Expecting either a value, list or function but got 'DURING'.", although `GET /rest/api/3/jql/autocompletedata` leaves `during` out of its `jqlReservedWords` (178 words) |
| `EMPTY`, `NULL` | no error, but read as the keyword `empty`, not as a project key |
| `IT`, `NO`, `AT`, `BE`, `THE` | read as plain values ("The value 'IT' does not exist for the field 'project'.") |
| `ITS` | read as the project key |

**Conclusion (OBSERVED):** JQL the app builds quotes a project key when Jira may not read it bare: one of the
`jqlReservedWords` in any letter case, `EMPTY`, `NULL`, `DURING`, or a key that is not a plain upper-case key; it also
quotes the stop words Atlassian's search page lists, which parse bare as values above, since a quoted key means the same (`jqlProjectKey` in `src/resolver-deps.ts`; `pageImpactOf` uses it). An ordinary key stays bare, which
keeps a long issue-search address short; the page does not offer Open for an address over 8,000 characters.

## P5. Workflow search order (read-only probes, 22 Dec 2026)

No writes: `GET /rest/api/3/workflows/search` only. The site has 22 workflows.

| Request | Answer |
|---|---|
| `?startAt=N&maxResults=5` (no `orderBy`), every page | 200 each; the workflows come sorted by name |
| `?startAt=N&maxResults=5&orderBy=created`, every page | 200 each; a different order from the default, starting with the system workflow `jira` |
| the same, read twice | the same 22 ids in the same order |
| `?maxResults=50&orderBy=created` (one page) | the same ids in the same order as the five pages of 5 |

Each workflow carries a `created` time; two older ones (`jira` among them) both answer `1970-01-01 00:00:00.0`, and
their order was the same on every read.

**Conclusion (OBSERVED):** `orderBy=created` gives one order that stays the same across pages and reads; the default
order is by name, so a rename can move a workflow to another page. The workflows stage reads the search in creation
order (`src/crawl/workflows-v2.ts`). That a workflow created later is listed after every older one, and that a deletion
only moves later ones up, is what the order means; it was not tested with a write.

## P6. Negated full-text clauses and project lists with an unknown key (read-only probes, 22 Dec 2026)

No writes: `POST /rest/api/3/search/approximate-count`, `POST /rest/api/3/search/jql` and `POST /rest/api/3/jql/parse`
only. `zzqqx` is a word no issue holds. APPS has 12 issues, all with a Severity value; PAPI has 2.

| JQL | Issues |
|---|---|
| `project = APPS AND text ~ "\"Accounts\""` | 2 |
| `project = APPS AND text ~ "\"Accounts\"" AND NOT text ~ "zzqqx"` | 0 |
| `project = APPS AND NOT text ~ "zzqqx"` | 0 |
| `project = APPS AND Severity is not EMPTY` | 12 |
| `project = APPS AND Severity is not EMPTY AND NOT text ~ "zzqqx"` | 0 |
| `project = PAPI` | 2 |
| `(project = APPS AND NOT text ~ "zzqqx") OR project = PAPI` | 0 |
| `project = APPS AND (summary ~ "zzqqx" OR NOT text ~ "zzqqx")` | 0 |
| `project = APPS AND NOT (NOT text ~ "zzqqx")` | 0 |
| `project = APPS AND textFields ~ "\"Accounts\"" AND NOT textFields ~ "zzqqx"` | 0 |
| `project = APPS AND NOT summary ~ "zzqqx"` | 12 |
| `project = APPS AND text ~ "\"Accounts\"" AND NOT summary ~ "zzqqx"` | 2 |
| `project = APPS AND (text ~ "\"Accounts\"" OR NOT summary ~ "zzqqx")` | 12 |
| `project = APPS AND text ~ "\"Accounts\"" AND text !~ "zzqqx"` | refused: "The operator '!~' is not supported by the 'text' field." |
| `project in (GONEZZ, PAPI)` (no project GONEZZ) | 2 (PAPI-1, PAPI-2) |
| `project in (GONEZZ, APPS) AND Severity is not EMPTY` | 12 (APPS-1 to APPS-12) |
| `project = GONEZZ` | 0 |

Every query above parsed without error except the `!~` one.

**Further read-only probes, 22 Dec 2026** (same calls, plus `GET /rest/agile/1.0/board/{id}/issue` with and without
`jql`). No issue on the site has a description (`description is not EMPTY`: 0 in every project), so a negated clause
on `description` matches no issue on its own.

| JQL | Issues |
|---|---|
| `NOT text ~ "zzqqx"` (also with ORDER BY) | 0 |
| `NOT text ~ "zzqqx" OR project = PAPI` | 2 (PAPI's) |
| `(NOT text ~ "zzqqx" OR project = PAPI) OR project = APPS` | 14 |
| `NOT (text ~ "zzqqx" AND project = APPS) OR project = PAPI` | 11 (every issue outside APPS) |
| `NOT (text ~ "zzqqx" OR summary ~ "zzqqx") OR project = PAPI` | 2 |
| `NOT (project = APPS OR NOT text ~ "zzqqx") OR project = PAPI` | 2 |
| `NOT (text ~ "zzqqx" AND project = APPS) AND project = PAPI` | 0 |
| `NOT (project != APPS OR text ~ "zzqqx") OR project = PAPI` | 0 |
| `NOT NOT (project = APPS AND NOT text ~ "zzqqx") OR project = PAPI` | 0 |
| `project = APPS AND Severity = "S1 Critical"` | 2 |
| `project = APPS AND Severity = "S1 Critical" AND NOT text ~ "zzqqx"` | 0 |
| `(project = APPS AND Severity = "S1 Critical") OR (project = PAPI AND NOT text ~ "zzqqx")` | 0 |
| `project = APPS AND NOT description ~ "zzqqx"` | 0 |
| `(project = APPS AND NOT description ~ "zzqqx") OR project = PAPI` | 2 |
| `NOT description ~ "zzqqx" OR project = PAPI` | 2 |
| `project = APPS AND (NOT description ~ "zzqqx" OR Severity = "S1 Critical")` | 2 |
| `(project = APPS AND NOT "Root cause" ~ "zzqqx") OR project = PAPI` | 2 |
| `(project = APPS AND NOT "Affected service" ~ "zzqqx") OR project = PAPI` | 14 |
| Board 42 (filter 10052), no extra JQL | 3 |
| Board 42 with `jql=project = APPS` | 2 |
| Board 42 with `jql=NOT text ~ "zzqqx" OR project = APPS` (and with the operands swapped) | 0 |

**Further read-only probes, 22 Dec 2026: what the negated clause is AND-ed with.** Same calls. `project = PAPI` and
`project != APPS` alone return 2 and 11; `Severity is not EMPTY` alone 19; `project != PDASH AND Severity != "S1 Critical"`
alone 16; `summary ~ "incident"` alone 0.

| JQL | Issues |
|---|---|
| `(NOT text ~ "zzqqx" AND <x>) OR project = PAPI`, for `<x>` each of `priority != Highest`, `NOT priority = Highest`, `priority = Highest`, `project != APPS`, `NOT project = APPS`, `project not in (APPS)`, `Severity is not EMPTY`, `Severity is EMPTY`, `assignee is not EMPTY`, `status was not Done`, `NOT description ~ "zzqqx"`, `NOT environment ~ "zzqqx"`, `NOT comment ~ "zzqqx"`, `NOT "Root cause" ~ "zzqqx"`, `NOT "Affected service" ~ "zzqqx"`, `NOT summary ~ "zzqqx" AND priority != Highest` | 0 |
| `(NOT text ~ "zzqqx" AND <x>) OR project = PAPI`, for `<x>` each of `NOT summary ~ "zzqqx"`, `summary !~ "zzqqx"`, `NOT summary ~ "incident"`, `summary !~ "incident"`, `summary ~ "zzqqx"`, `summary ~ "incident"`, `summary ~ "a"`, `summary ~ "the"` | 2 (PAPI's) |
| `NOT text ~ "zzqqx" AND project != APPS` | 0 |
| `NOT text ~ "zzqqx" AND NOT summary ~ "zzqqx"` | 0 |
| `Severity is not EMPTY AND NOT text ~ "zzqqx"` | 0 |
| `cf[10114] is not EMPTY AND NOT text ~ "zzqqx"` | 0 |
| `project != PDASH AND Severity != "S1 Critical" AND NOT text ~ "zzqqx"` | 0 |

**Further read-only probes, 22 Dec 2026: two negated full-text clauses in one AND.** Same calls (every query parsed
without error). `yyqqx` is a second word no issue holds.

| JQL | Issues |
|---|---|
| `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project = PAPI` | 2 (PAPI's) |
| `(NOT text ~ "zzqqx" AND NOT textFields ~ "yyqqx") OR project = PAPI` | 2 |
| `NOT (text ~ "zzqqx" OR text ~ "yyqqx") OR project = PAPI` | 2 |
| `(NOT text ~ "zzqqx" AND NOT text ~ "zzqqx") OR project = PAPI` | 2 |
| `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx" AND NOT summary ~ "zzqqx") OR project = PAPI` | 2 |
| `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx" AND summary ~ "a") OR project = PAPI` | 2 |
| `(NOT text ~ "zzqqx" AND NOT (summary ~ "yyqqx" OR text ~ "yyqqx")) OR project = PAPI` | 2 |
| `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR Severity = "S1 Critical"` | 3 |
| `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR Severity is not EMPTY` | 19 |
| `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR (Severity = "S1 Critical" AND project = APPS)` | 2 |
| `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx" AND project = APPS) OR project = PAPI` | 0 |
| `(NOT text ~ "zzqqx" AND text ~ "zzqqx") OR project = PAPI` | 0 |
| `(NOT text ~ "zzqqx" AND NOT (text ~ "yyqqx" AND summary ~ "a")) OR project = PAPI` | 0 |
| `(NOT text ~ "zzqqx" AND NOT description ~ "yyqqx") OR project = PAPI` | 0 |
| `(NOT text ~ "zzqqx" AND NOT comment ~ "yyqqx") OR project = PAPI` | 0 |
| `NOT text ~ "zzqqx" AND NOT text ~ "yyqqx"` | 0 |
| `((NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project = PAPI) AND priority != Highest` | 0 |
| `((NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project = PAPI) AND project != APPS` | 0 |
| `((NOT text ~ "zzqqx" AND summary ~ "a") OR project = PAPI) AND project != APPS` | 0 |
| `((NOT text ~ "zzqqx" AND NOT summary ~ "zzqqx") OR project = PAPI) AND project = PAPI` | 0 |
| Board 42 with `jql=(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project = APPS` | 0 |

**Further read-only probes, 22 Dec 2026: Summary clauses beside a negated full-text clause.** Same calls
(`search/jql` and `approximate-count` agreed; every query parsed clean under strict validation). `wwqqx` is a third
word no issue holds.

| JQL | Issues |
|---|---|
| `(NOT text ~ "zzqqx" AND summary ~ "a" AND summary ~ "the") OR project = PAPI` | 2 (PAPI's) |
| `(NOT text ~ "zzqqx" AND NOT summary ~ "zzqqx" AND NOT summary ~ "yyqqx") OR project = PAPI` | 2 |
| `(NOT text ~ "zzqqx" AND summary ~ "incident" AND summary ~ "service") OR project = PAPI` | 2 |
| `(NOT text ~ "zzqqx" AND summary ~ "incident" AND NOT summary ~ "yyqqx") OR project = PAPI` | 2 |
| `(NOT text ~ "zzqqx" AND summary !~ "yyqqx" AND summary !~ "wwqqx") OR project = PAPI` | 2 |
| `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx" AND summary ~ "a" AND summary ~ "the") OR project = PAPI` | 2 |
| `NOT (text ~ "zzqqx" OR summary ~ "yyqqx" OR summary ~ "wwqqx") OR project = PAPI` | 2 |
| `(NOT text ~ "zzqqx" AND summary ~ "zzqqx" AND summary ~ "yyqqx") OR project = PAPI` | 2 |
| `("Summary" ~ "zzqqx" AND NOT text ~ "zzqqx") OR project = PAPI` | 2 |
| `(NOT text ~ "zzqqx" AND summary ~ "incident" AND summary ~ "service") OR Severity = "S1 Critical"` | 3 |
| `((NOT text ~ "zzqqx" OR project = ITS) AND summary ~ "incident") OR project = PAPI` | 0 |
| `((NOT text ~ "zzqqx" OR project = ITS) AND summary ~ "a") OR project = PAPI` | 0 |
| `(NOT text ~ "zzqqx" AND (summary ~ "a" OR summary ~ "the")) OR project = PAPI` | 0 |
| `(NOT text ~ "zzqqx" AND summary is not EMPTY) OR project = PAPI` | 0 |
| `(project = APPS AND (NOT text ~ "zzqqx" OR project = ITS)) OR project = PAPI` | 0 |

**Conclusion (OBSERVED), replacing the first reading of the tables above:** a `text ~` or `textFields ~` clause under an
odd number of NOTs empties the whole query when, once the NOTs are pushed down to the clauses, only ANDs stand between
it and the root, whatever the other operands are (negative operators such as `!=`, `not in` and `is not EMPTY`
included, and the clause on its own). Inside an operand of an OR, an AND joins it to every other operand except single Summary text clauses (`summary ~` or
`summary !~`, negated or not; one or more of them) and other negated full-text clauses; a group beside it (an OR of
Summary clauses, or an OR inside the AND that holds the negated clause) joins it, and so does `summary is not EMPTY`:
`(project = APPS AND NOT text ~ ...) OR project = PAPI` returned none of PAPI's issues, while
`(NOT text ~ ... AND NOT summary ~ ...) OR project = PAPI` and `(NOT text ~ ... AND NOT text ~ ...) OR project = PAPI`
returned PAPI's 2. An OR that is itself an operand of an AND is joined through it:
`((NOT text ~ ... AND NOT text ~ ...) OR project = PAPI) AND project != APPS` returned none. As an
operand of the top-level OR it only matches no issue itself: the other operands' issues come back. A negated clause on one text field
(`NOT description ~`, `NOT "Root cause" ~`) only leaves out the issues where that field is empty; it never empties the
other operands. A board ANDs its filter with the JQL it is given, so a negated full-text operand of a top-level OR in a
board's sub-filter or quick filter is joined, and the board shows nothing. Because no issue on this site has a
description, whether `NOT text ~` behaves the same on a site whose issues hold descriptions was not tested; the engine
says so on every row it changes for it (`fullTextClause`, `negatedFullText` and `fullTextClausesIn` in
`src/impact/full-text-clauses.ts`, `onNegatedFullText` in `src/impact/dead-projects.ts`).

A project list with a value no project answers to still returns the issues of the projects it does name (`project in
(GONEZZ, PAPI)`: PAPI's 2), so the engine keeps those projects and notes the others (`clauseScope` and
`unmatchedProjectValues` in `src/impact/jql-scope.ts`, `unresolvedProjectsNote` in `src/impact/dependents.ts`). Such a
value may also be a project the app cannot browse, or a project's former key, so the engine does not narrow by it where
it cannot tell. Why Jira treats the negated full-text clause so was not found; it is recorded as seen on this site.

## P7. Item order inside a page of the crawl's offset lists (read-only probes, 22 Dec 2026)

No writes: `GET` only, each list read three times at several page sizes (`maxResults`).

| List | Pages seen (`D`: a project Jira lists as deleted) | Same on every read |
|---|---|---|
| `GET /config/fieldschemes/1/projects`, size 1 | `10000D` / `10001D` / `10002D` / `10037` / `10038` | yes |
| same, size 2 | `10000D, 10001D` / `10002D, 10037` / `10038` | yes |
| same, size 3 | `10002D, 10000D, 10001D` / `10038, 10037` | yes |
| same, size 4 | `10002D, 10037, 10000D, 10001D` / `10038` | yes |
| same, size 100 | `10002D, 10038, 10037, 10000D, 10001D` | yes |

Each page of a field scheme's project list is a slice of the id order, but the items inside a page come in another
order. The scheme field lists, `project/search`, `/screens`, `/screenscheme`, `/fieldconfiguration`,
`/fieldconfiguration/{id}/fields` and `/workflowscheme` kept one order at every page size tried (sizes between 2 and 30,
and one big page). Read through the crawl's pager at sizes 2 to 30, every list above, the field scheme's project list
included, gave the same set of ids as one big page and never stepped back. So the crawl's overlapping pager (`pageOffsetOverlapping` in `src/crawl/shared.ts`)
counts a page as overlapping when it holds any item already read, not only when its first item was.

## 9. Teardown and verification

Order: boards 45, 44; filters 10058-10061, 10057; projects 10040 and 10041 with `DELETE /rest/api/3/project/{id}?enableUndo=false`
(204; `GET` then 404; issues go with them); field schemes 37 and 38 (`DELETE /config/fieldschemes/{id}` -> 200
`{"id":"37","deleted":true}`; no 409 once their projects were deleted); workflow schemes 10043, 10042, 10044; workflows
(3); issue type screen schemes 10046, 10045, 10047; screen schemes 10060, 10058, 10059; screens 10066, 10064, 10065;
issue type scheme 10252; fields trashed then `DELETE /rest/api/3/field/{id}` (303, task COMPLETE). A second pass removed
five auto-made objects the first pass had missed (screen schemes 10057, 10061; screens 10063, 10067; issue type scheme
10253; their ids equalled ids of other ledger objects): all 204. Every ledger object is marked deleted.

Verification: the inventory taken before any write (`inventory-before.json`) was compared with one taken after teardown
(`inventory-after2.json`): **no differences**. It covers the six Quillbrook fields (name, clause names, searcher,
contexts and Severity/Customer impact options), schemes 1, 35, 36 (metadata, every field item with parameters, projects),
Severity's parameters in 36, filters 10052-10056 (name, JQL, description, shares), boards 42/43 (board, configuration,
projects), screen 10062 tab fields, workflow "Quillbrook incident workflow" (rules; rule instance ids, which Jira renews
on every read, ignored), the project-to-scheme map, Quillbrook issue counts (APPS 12, ITS 8, PAPI 2, PDASH 1, Severity
set 19), and site-wide lists: fields (113), custom fields (70), trashed fields (20), projects incl. trashed (9), field
schemes (5), screens (45), screen schemes (29), issue type screen schemes (15), issue type schemes (14), workflow
schemes (15), workflows (22), filters (15), boards (4), statuses (36), issue types (19), field configurations (4). A
name scan of permission, notification, priority and security schemes, dashboards, project categories and all fields
found nothing left.

## Claims and verdict implications

| Claim | Evidence | Verdict implication for Config Truth |
|---|---|---|
| A rename keeps saved JQL as written; it is never rewritten | E1: filter 10058 reads `"Vendor reference"` at +0 s, +45 s, +600 s after the rename | F-01 stands: the dependent is the saved JQL text. |
| JQL with the old name fails validation at once, but search may keep matching it | E1: strict parse "Field 'Vendor reference' does not exist or you do not have permission to view it."; counts and board kept 5 for 10 min; one former name dropped to 0 within a minute, another still matched after 15 min | Keep BREAKS F-01, but word it as "Jira reports `<old name>` as an unknown field in this JQL; its results may look unchanged for a while and then come back empty". Do not say it fails immediately. `cf[N]` stays NONE F-02 (parsed clean). |
| Unknown fields do not make search fail | E1 control: never-existing name -> `count 0`, `issues []`, only strict parse errors | Broken JQL is silent at run time. Any live check (`field.valueCount`) must use `cf[N]` and should run `POST /jql/parse?validation=strict` first, or a zero can mean "field unknown". |
| Deleted (trashed) field: JQL error text and form | E4: "Field 'Vendor reference' does not exist or you do not have permission to view it." and "Field 'cf[10122]' does not exist or you do not have permission to view it."; by-name count 0, `cf[N]` count still 5 (a `~` clause, at +0 s and +30 s only); board on by-name filter 0 issues; P3b: on fields trashed a month earlier every `cf[N]` clause tried matched no issue | delete/jql F-06 BREAKS stands for both forms (both fail validation). Consequence: by name returns nothing; a `~` clause by `cf[N]` still returned the stored values in the 30 s after the trash, and on fields in the trash for a month no `cf[N]` clause matched; `is not EMPTY` by `cf[N]` on a trashed field that holds values was not tried. Board on a by-name filter empties (F-06 boards). |
| Trashed field and workflow rules | E4: rules kept unchanged; validator stops blocking (204 without a value); condition hides the transition; post function -> 422 "...references the Vendor reference field, which is in the trash..." | delete/workflows F-09 BREAKS stands for two of the three: post function "transition `<t>` fails while the field is in the trash" (the 422); condition "transition `<t>` is no longer offered" (hidden). The required validator is MAY_CHANGE F-09, not BREAKS: "Transition `<t>` no longer requires `<F>` while the field is in the trash: Jira lets it complete without a value". A lost check that no user sees failing is not BREAKS (README, the rules above the Verdict table). Restore brings every rule back. |
| Required-field validator for a field outside the project's scheme | E2e (field in another live project's scheme) and E3 (no scheme): `ignoreContext` true and false both 204 without a value; E0 controls blocked | removeFromFieldScheme/workflows: replace "may block" with "stops enforcing": the transition passes without the field in `<keys>`. MAY_CHANGE F-09 (reused), consequence "Transition `<t>` in `<keys>` no longer requires `<F>`: Jira skips a field the project's field scheme does not hold, whatever ignoreContext says". Not BREAKS: a lost check that no user sees failing is not BREAKS (README, the rules above the Verdict table). `ignoreContext` makes no difference on a field-schemes site. |
| JQL matching after removal from a scheme | E2e: counts unchanged (Gold 2, empty 2, not empty 4); strict parse clean; issue reads omit the value | removeFromFieldScheme/jql: issues in the project **keep matching**. When another scheme with a live project still holds F: NONE or COSMETIC, "saved JQL still matches any values stored in `<keys>`, although the field is hidden there" ("any", since a project may store none). Not "may stop matching". |
| Values after removal from a scheme | E2e: issue read and `*all` omit the value; re-adding brings all back, counts as before | removeFromFieldScheme/data BREAKS F-11 ("stay stored, not accessible until added back") is confirmed. |
| Writes after removal from a scheme | E2e: edit/create 400 "Field 'customfield_10123' cannot be set. It is not on the appropriate screen, or unknown."; `overrideScreenSecurity` 403 for a user | removeFromFieldScheme/automation Edit/Create BREAKS F-21 confirmed for REST (automation itself not run). |
| Field in no scheme and JQL | E3: strict parse errors for name and `cf[N]` (texts above); `GET /field` and autocomplete drop it; search still returned the values; E2d: a scheme with no live project counts as no scheme after about 15 s | "Last scheme" must mean the last scheme **with a live project**. Then removeFromFieldScheme/jql becomes BREAKS (F-06 reused or F-29): "Jira's JQL validation then reports `<F>` as unknown, by name and by `cf[N]`". The fieldSchemes stage's "in no scheme" warning must count fields only in projectless schemes too. |
| Lag after scheme changes | E2d: createmeta at once; `/field`, autocomplete, strict parse, `/projects/fields` within about 15 s; `isRequired` in `/projects/fields` lagged longer | A crawl or live check right after a scheme edit can read the old state; `/projects/fields` is not a safe live check of `isRequired`. |
| Required in the scheme, not on the create screen | E5: createmeta omits the field; create without it -> 400 "Contract tier: Contract tier is required."; REST create/edit with it succeed though no screen holds it | setRequiredInFieldScheme/screens BREAKS F-26 confirmed for every create that does not send F (UI create form not tested: the field is not offered there per createmeta). REST integrations reading createmeta do not see F at all. Data row MAY_CHANGE: a REST edit of other fields and a screenless transition still pass on issues without a value. |
| Screens do not gate REST writes | E5/E5b: PUT and POST set CT while it was on no SUPON screen (204/201); editmeta omitted it; CT was required in SUPON's scheme, and a field the scheme holds as optional was not tried | removeFromScreen/automation F-31 MAY_CHANGE is cautious enough; REST writes as a user were not blocked by the screen. The F-30 rows say a REST edit "can" set the field only where the project's field scheme requires it, and "may" elsewhere (not tested). |
| Contexts on a field-schemes site | E6: project context create 201 and changes the project's options; global context rename 204; narrowing it 400 "The global context cannot be made non-global..."; deleting it 400 "The global context cannot be deleted..."; a context naming SUPON does not make the field available without the scheme | The resolver's refusal of narrowContext on fieldSchemes snapshots is right (Jira itself refuses). `fieldProjectIds` from scheme membership, ignoring contexts, is right. A project context still changes options per project: a future "add project context" change would be MAY_CHANGE on values, not availability. |
| Trashed field in schemes and screens | E4: scheme row kept without `allowedOperations`; field leaves screen tab lists; both return on restore | delete/fieldSchemes COSMETIC F-10 ("stays listed while in the trash") confirmed (a scheme that requires the field in a live project is MAY_CHANGE F-10: whether creates there still require it while it is in the trash was not tested); screen placement disappears while trashed and returns on restore. |
