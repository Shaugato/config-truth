# Config Truth privacy policy

Last updated: 22 December 2026

Config Truth is a Forge app for Jira Cloud, built and maintained by Shaugato Paroi in Melbourne, Australia. It tells a
Jira administrator what a change to a custom field would break. This policy says what the app reads, what it stores,
where that data lives and how to remove it.

## Who can use it

Only Jira administrators. The app's page sits in Jira's admin settings, and every request from the page is checked
first: the app asks your Jira site whether your account holds the "Administer Jira" permission, and refuses the
request if it does not. To make that check, your Atlassian account id is sent to your own Jira site. The answer is used
for that one request and is never kept or stored.

## What the app reads

The app reads your Jira site's configuration through Atlassian's REST APIs, acting as the app: projects, custom
fields, field contexts, screens and screen schemes, field schemes or field configurations, work types, workflows and
workflow schemes, saved filters, boards and quick filters, service desks and request types.

It also asks Jira for approximate issue counts (how many issues hold a value in a field) and checks JQL queries for
errors. It does not read issue content, comments, attachments or user profiles. It does not ask Jira for the owner of a
saved filter. Jira's answer about a filter lists who subscribes to it; the app keeps only the number of subscriptions.

The app is read-only towards Jira. It never creates, changes or deletes anything in your Jira site.

## Automation rule exports

Atlassian does not let Forge apps read automation rules. If you want them in the reports, you choose an exported rules
file on the app's Automation rules page. The file is read in your browser. Only the following is sent to the app: the
id of every rule in the file and, for each place a rule names a custom field, the rule's name, state and projects, the
component, where it sits in the rule and the text that names the field. The rest of the file never leaves your
browser.

## What the app stores

The app stores, in Forge storage (Atlassian's key-value storage for this app, on Atlassian's infrastructure):

- the latest configuration snapshot: names, ids and settings of the configuration objects listed above (including
  workflow transition and status names), and the JQL text of saved filters, quick filters and board sub-filters.
  Descriptions of fields, screens and field schemes are not stored
- where workflow rules name a custom field: the rule type and the path of the setting that names it. For a rule from
  another app, a settings key that is not a plain name is written as `*`. Setting values are not stored
- the status and warnings of the latest crawl; while a crawl waits for Jira's hourly limit on the app's calls, the
  stage and position it will go on from and when; the number of points of Jira's hourly limit this site's crawl has
  used in the current hour; and a short index of crawl runs (each run id, whether it still needs
  cleaning, and how far that cleanup has got), used to remove older runs
- the automation references you imported, if any
- your site's base URL, used to build links into Jira

The snapshot does not store account ids, user names or email addresses. Queries can name people, so before the JQL of
a saved filter, quick filter or board sub-filter is stored, the app replaces each person in it with `"(user)"`:

- the values of user clauses, such as `assignee = <account id>`, `worklogAuthor`, `agentSessions` owners, or a user
  custom field (matched by its id or its name, including one Jira's field list leaves out)
- the user after `BY` in a history clause, such as `status changed BY <account id>`
- the arguments of functions that take a user, such as `approver(...)`, `pendingApprovalBy(...)` or
  `spacesLeadByUser(...)`, and the value a `customerDetail(...)` search matches a customer on
- anything else shaped like an account id or an email address

The rest of the query is kept as written, because the app needs it to tell which fields it uses. A value after a
project clause (`project`, or its other name `spaceJira`) is a project, so it is kept even if it looks like an email
address. A name typed as plain text elsewhere in a query, for example in a text search, is not recognised as a person
and stays as written. For a board that lives in a user's profile, the app does not store that location. A snapshot
stored by an earlier version of the app is cleaned the same way the first time it is read, and any filter owners and
field, screen or field scheme descriptions it holds are dropped.

A custom field's description is shown on the app's field page. It is read live from Jira when you open the field and
is never stored, because an administrator may have written a person's name into it.

Issue counts and field descriptions are fetched live when you open a field and are not stored. The app keeps no copy
of your data anywhere other than Forge storage.

## Logs

While a crawl runs, the app writes short progress and error lines to Forge's logging, which stays on Atlassian's
platform. These lines can include the names and ids of configuration objects, such as a field or board name. Atlassian
may make these logs available to me, as the app's developer, under Atlassian's rules for Forge app logs. I use them
only to fix problems with the app.

## What leaves Atlassian

Nothing. The app runs entirely on Atlassian's Forge platform. Its manifest declares no outside servers, so it cannot
call anything outside Atlassian. It has no analytics or tracking, and I do not sell or share your data.

## Keeping and removing data

- Each new crawl replaces the previous snapshot. The old one is deleted once the new one is complete.
- **Clear import** on the Automation rules page deletes the imported automation references.
- Uninstalling the app removes its Forge storage, following Atlassian's data retention rules for Forge apps.

## Changes to this policy

If the app starts to read or store anything new, I will update this page and the date at the top. The history of this
file is public in the repository.

## Contact

Questions about privacy: open an issue at https://github.com/Shaugato/config-truth/issues. Please do not include any
of your site's data in a public issue.
