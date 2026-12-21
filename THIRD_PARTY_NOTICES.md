# Third-party notices

The admin page bundle (`apps/first-cut/static/admin/main.js`, built by `pnpm build:ui`) and the Forge functions include
code from the packages below, and from those packages' own dependencies. Each keeps its own licence; the full texts
ship with the packages in `node_modules`. The table lists the direct dependencies and the transitive ones whose code
is known to end up in the bundles.

| Package | Version | Licence | Where it ends up |
|---|---|---|---|
| react | 18.3.1 | MIT, Copyright (c) Facebook, Inc. and its affiliates | admin page bundle |
| react-dom | 18.3.1 | MIT, Copyright (c) Facebook, Inc. and its affiliates | admin page bundle |
| scheduler | 0.23.2 | MIT, Copyright (c) Facebook, Inc. and its affiliates | admin page bundle (through react-dom) |
| @forge/bridge | 7.3.0 | Atlassian Developer Terms | admin page bundle |
| iframe-resizer | 4.4.5 | MIT, by David J. Bradshaw | admin page bundle (through @forge/bridge) |
| @forge/i18n | 1.0.1 | Atlassian Developer Terms | admin page bundle and Forge functions (through @forge/bridge and @forge/api) |
| @forge/egress | 3.0.1 | Atlassian Developer Terms | admin page bundle and Forge functions (through @forge/bridge and @forge/api) |
| lodash | 4.18.1 | MIT, Copyright OpenJS Foundation and other contributors | admin page bundle and Forge functions (through @forge/i18n) |
| @forge/api | 8.5.0 | Atlassian Developer Terms | Forge functions |
| @forge/auth | 1.0.0 | Atlassian Developer Terms | Forge functions (through @forge/api) |
| @forge/util | 4.0.0 | Atlassian Developer Terms | Forge functions (through @forge/api) |
| @forge/manifest | 13.9.0 | Atlassian Developer Terms | Forge functions (through @forge/api) |
| headers-utils | 3.0.2 | MIT | Forge functions (through @forge/api) |
| @forge/kvs | 2.1.2 | Atlassian Developer Terms | Forge functions |
| @forge/events | 3.0.10 | Atlassian Developer Terms | Forge functions |
| @forge/resolver | 2.0.2 | Atlassian Developer Terms | Forge functions |

The Atlassian Developer Terms are at https://developer.atlassian.com/platform/marketplace/atlassian-developer-terms/.

To list every production dependency with its licence, run `pnpm licenses list --prod` from the repo root after
`pnpm install`.

`tools/reach-check/openapi/jira-software.json` is Atlassian's published OpenAPI description of the Jira Software REST
API, kept unchanged; a test reads the OAuth scopes it lists for the board endpoints.
