# Config Truth

Find out what a change to a Jira custom field will break, before you make it.

I work with Jira at two companies, and their configurations are very different.

In Jira a custom field is referenced from a lot of places. Saved filters name it in their JQL, by name or by id.
Boards use it through their filter, quick filters and sub-filter. Workflow conditions, validators and post functions
name it. It sits on screens, in field schemes, on request type forms and in automation rules. Nothing in Jira tells you
all of that before you change the field.

So you delete a field that looks unused, or rename one to tidy things up. A filter quietly returns nothing. A board
goes empty. A transition starts failing. You find out from your users.

Small and medium teams usually have one Jira admin and no staging site. Jira's own tooling for this is thin,
especially on the lower plans: it shows the screens and contexts a field is on, not every filter, board, workflow rule
and automation rule that names it. I wanted an honest answer to one question: what depends on this field, and what
happens to each of those things if I change it? If you look after Jira for your team, I hope it saves you a few
surprises.

## What it does

Config Truth is a Forge app for Jira Cloud.

1. **Crawl.** From the admin page, the app reads your configuration through Jira's REST APIs and keeps a snapshot in
   Forge storage. It never writes to Jira.
2. **Pick a field.** The Custom fields page lists every custom field with a count of what depends on it.
3. **Pick a change.** Delete, rename or remove from a screen. On sites with field schemes, also remove from a field
   scheme or make required or optional there. On sites with field configurations, also hide the field or restrict it
   to some projects.
4. **Read the report.** A headline and four totals, then every dependent object grouped by kind (filters, boards,
   workflows, ...), each marked with one of four verdicts:

| Verdict | Meaning |
|---|---|
| Breaks | Something stops working: a filter returns nothing, a board goes empty, a transition fails. |
| May change | It may behave differently; the row says what is not known. |
| Cosmetic | You will see a difference, but nothing stops working. |
| Unaffected | It depends on the field, but this change does not touch it. |

Each row names the object, the rule id behind its verdict, a one-line summary, the details (such as the
filter's JQL) and, where Jira has a page for it, a link into Jira. Every report ends with a **Not covered** list.

The rules are deterministic, and every verdict names the rule that decided it. It guesses nothing. What it cannot
read, it lists. Where a verdict rests on something I did not test, the row says what was not tested. Where nothing I
observed or Atlassian documents settles it, the row stays at "May change". The evidence is in
[docs/jira-behaviour-evidence.md](apps/first-cut/docs/jira-behaviour-evidence.md).

## What it reads

| Stage | What it reads |
|---|---|
| Projects | every project, its key, type and whether it is team-managed |
| Fields | custom fields (type, lock state, last used) and the JQL names of system fields |
| Contexts | each custom field's contexts, with their projects and work types |
| Screens | which screens hold each field, screen schemes and issue type screen schemes |
| Field schemes | field schemes, their projects and how each holds each field (sites on field schemes) |
| Field configurations | field configurations and their schemes, where a field is hidden or required (sites still on field configurations) |
| Workflows | workflows, their schemes and projects, and every rule that names a custom field |
| Filters | saved filters, their JQL and sharing |
| Boards | boards, their filter, quick filters, sub-filter, estimation and rank fields |
| Request types | service desks the app can see, their request types and each form's fields |

Only one of the two field stages runs on a site. Stages for products you do not have are skipped, and the reports
say so.

It does not read automation rules unless you import an export, dashboards and gadgets, Confluence macros, other apps
and integrations, JSM queues and SLAs, Forms, issue layouts, notification schemes, board swimlanes and card layouts,
or any issue content.

## Install

**[Install Config Truth on your Jira Cloud site](https://developer.atlassian.com/console/install/51bd12fd-3750-4add-846f-2520e642376d?signature=AYABeK8C5qreNOqPwbHcgThSuA8AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBar9IN%2BIoTpHEDQZ66KcZZAAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDL2WMWWr7RyDeJ%2BkkAIBEIA73WduRQ7qczqypsXlU%2FXe1w%2BsWXx%2BcrVPKtaeshDB%2FIiM%2BcfQmpG7hjC%2FQZVmLKHL2xWapQTzeu%2F%2FiyUAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgFXJ1cWDi2LV02Koq5EkvsMAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMIy58d9lSUNrnC%2BVDAgEQgDun1ZbhegfKxLI2SQMUXIG5oU5swZd%2B9DwBHnuuS1jBRUS%2BY%2Ff17U%2BMPYOigTcSdDpFJB%2BD14KuviVLYgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEARRtOO4ElymIjkQs%2FoumbwYAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAwKLqcEFTZvRGIAsIcCARCAO0UNBZ4x8PHMO44NJXHxtV1E045diSbgXYNU%2FyiHTAw8yOCP2TJFuHdbg8HBw7hJtR1hTya0pW%2FCG5yaAgAAAAAMAAAQAAAAAAAAAAAAAAAAAHfoyyOYO56cltvGDPgnu3b%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKZerPNyenC7SsRCqp7jXJMQ7LHUG8rLzZqZQj8i4pjWbgSQgokaQguQiahbv9LzrIqlz1GWYfDBeIdj63aWhs%2ByA4%3D&product=jira)**

The link opens Atlassian's install page, where you pick the site and approve the scopes listed below.

You can also deploy your own copy to your site; see [Build it yourself](#build-it-yourself).

A site admin installs it. After that, anyone with the "Administer Jira" permission can use it; every request is
checked for that permission. Open **Jira settings > Apps** and pick **Config Truth**.

On Jira Service Management, add Config Truth to the Service Desk Team role on each service project you want covered.
Without it the app cannot see that desk's request types, and the reports list it under Not covered.

| Scope | Why |
|---|---|
| `read:jira-work` | projects, fields, filters, issue counts, JQL and admin checks |
| `manage:jira-configuration` | reading contexts, field schemes, field configurations and workflows |
| `manage:jira-project` | reading screens and screen schemes |
| `read:board-scope:jira-software` | the board list |
| `read:board-scope.admin:jira-software` | board configuration and quick filters |
| `read:project:jira` | required by the board endpoints |
| `read:jql:jira` | required by the quick filter endpoint |
| `read:servicedesk-request` | service desks, request types and their fields |
| `storage:app` | keeping the snapshot in Forge storage |

The two `manage:` scopes sound like more than the app needs. Jira's classic scopes have no read-only option for these
reads. The app only sends GET requests, plus three POSTs that change nothing: an approximate issue count, a JQL check
and a permission check. The manifest also lets the admin page use inline styles.

## Using it

**Run a crawl.** On the Overview page, press **Start crawl** and watch each stage run. It works in the background in
steps and picks up where it stopped, so a big site takes a while. Crawl again after you change the configuration.

**Check a field.** Open **Custom fields**, pick a field and a change, and read the report. The field page also shows a
live, approximate count of the issues that hold a value.

**Add automation rules.** Forge apps cannot read automation rules, so the app reads the export instead:

1. In Jira, go to **Settings > System > Automation rules**, open the **...** menu and choose **Export rules**. If the
   export comes in several files, import each one.
2. In Config Truth, open **Automation rules** and choose the file. It is read in your browser. The app gets only two
   things: the id of every rule, and, wherever a rule names a custom field, the rule's name, state and projects, the
   component, where it sits and the text that names the field. The rest of the file stays in your browser.
3. Check the summary and press **Import**. **Clear import** removes it again.

## Privacy

Config Truth runs on Atlassian and is read-only towards Jira; nothing leaves Atlassian's platform and there is no
tracking. It stores the names, ids, settings and JQL of configuration objects, not issue content, descriptions or
user details. Before a query is stored, the users in its user clauses, and anything shaped like an account id or an
email address, are replaced with `"(user)"`. The full policy is in [PRIVACY.md](PRIVACY.md).

## Build it yourself

You need:

- Node 24.22.1 or later. Forge runs the app on Node 24, and the local scripts run `.ts` files directly with `node`. This
  is the version I build and test on.
- pnpm 11.5.3 (`corepack enable`, or `npm install -g pnpm@11.5.3`).
- The Forge CLI (`npm install -g @forge/cli`) and an Atlassian account for `forge login`.
- A Jira Cloud site where you are an admin. A free Atlassian developer site works.

```sh
git clone https://github.com/Shaugato/config-truth.git
cd config-truth
pnpm install
pnpm typecheck
pnpm test                                # builds the admin page (apps/first-cut/static/admin), then runs the tests

cd apps/first-cut
forge register "Config Truth"            # once: gives manifest.yml an app id of your own
forge lint
forge deploy -e development
forge install -e development --site <your-site>.atlassian.net --product jira
```

`forge deploy` uploads the built admin page, so build it before every deploy. `pnpm test` does that; `pnpm build:ui`
from the repo root builds it on its own. `forge register` may ask you to pick a developer space and to accept
Atlassian's terms.

To look at the page without Forge, build it, serve it with any static file server and add `?fixture=1`. It then runs
the real engine over a built-in sample snapshot. For example, from the repo root:

```sh
pnpm build:ui
python -m http.server 8080 -d apps/first-cut/static/admin
```

Then open http://localhost:8080/index.html?fixture=1. Without `?fixture=1` the page expects to run inside Jira, and it
shows an error that the call to the app failed.

The code layout, the crawl in detail and the full verdict table are in [How it works](apps/first-cut/README.md).

## Limits and known gaps

- Custom fields only. System fields are read only so they are never mistaken for a custom field.
- The report is as current as the last crawl, and automation as current as your last import.
- Screens are followed to projects, not work types. Which work type uses which workflow is not read.
- The snapshot does not record whether a field holds values. The live count is Jira's approximate count; where a
  field type cannot be counted, the page says so.
- Request types are read only for service desks where the app is in the Service Desk Team role.
- Jira's behaviour was observed on one test site. Where something was not tested, such as the service portal or an
  automation rule actually running, the row says so.
- On sites with field schemes, everything the app reads about them comes from an API Jira still marks as
  experimental, so a change on Jira's side can break that stage.
- On a big site Forge can refuse storage calls for a moment. The page says so and you can try again.

## Support

Found a wrong verdict? Please [open an issue](https://github.com/Shaugato/config-truth/issues) and say which change
you checked and what Jira actually did. To report a security problem, see [SECURITY.md](SECURITY.md).

## Licence

MIT. See [LICENSE](LICENSE).
