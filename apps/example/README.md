# Bridgekit HR/Learning Client Project

This private npm workspace owns a verified mirror of the HR/Learning
Integration Definition, Client Project behavior, APP repositories and
migrations, environment composition, and example Action Delivery Drivers used
by the repository's local runtime.

It is intentionally not published. The canonical standalone source lives under
[`packages/create-bridgekit-project/templates/example`](../../packages/create-bridgekit-project/templates/example),
and `npm run template:check` rejects production-source drift, unsafe imports,
credentials, generated output, or local databases in that template.

For public installation, generate an independently owned copy with
`npm create @niceandjunky/bridgekit-project@latest` and choose
**HR/Learning Example**. Do not install this private workspace from npm or
clone the monorepo as an end-user path. See the
[installation guide](../../docs/technical/installation.md).

Client Project production modules consume only
`@niceandjunky/bridgekit-engine` and
`@niceandjunky/bridgekit-baseline`; Engine and Baseline do not depend on this
workspace.

The workspace participates in the coordinated build. The private root
application composes it for contributor operation and end-to-end verification.
This README and workspace are maintained as the source of the generated
Example, while standalone projects install and compose the public Engine and
Baseline package roots directly.

## Concrete Sync Process

This Client Project registers `hr-employees-learning`:

```text
Source System: HR
Destination System: Learning
Canonical Entity: Employee
Recurrence: daily at 01:00 UTC
Bootstrap policy: required-once
Normal Destination polling: none
```

The process contribution supplies concrete Employee refresh, reconciliation,
mapping, absence, and Bootstrap activation behavior. The Engine owns the
generic schedule, persistence, revision checks, TAR lifecycle, worker claims,
and Action Delivery coordination.

## Sync operator CLI

The canonical operator entry point is:

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- <command>
```

Build the workspace and point the CLI at the Engine's existing APP Database.
SQLite is used below, but inspection and lifecycle commands also support
PostgreSQL 16, MySQL 8.0, and MariaDB 10.11 with complete URLs and the matching
`APP_TLS_*` and `APP_POOL_*` settings. `postgresql` normalizes to `postgres`.

```bash
npm run build --workspace @niceandjunky/bridgekit-example

APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule inspect --process hr-employees-learning

APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap status --process hr-employees-learning
```

Every lifecycle command requires `--process <name>`. The supported groups are:

```text
sync schedule inspect
sync schedule enable
sync schedule disable --confirm
sync schedule run-now

sync bootstrap status
sync bootstrap cases
sync bootstrap refresh --source | --target
sync bootstrap approve-all
sync bootstrap approve
sync bootstrap reject
sync bootstrap classify --classification UNMANAGED
sync bootstrap apply --confirm
```

The `sync` CLI never imports a database driver into presentation code or edits
Bootstrap, lease, mapping, TAR, retry, or delivery state directly.
Schedule commands call the Sync Persistence module directly.
`SyncBootstrapOperatorService` owns the Bootstrap operator operations, while
Client Project modules contribute concrete refresh and activation semantics.
Read-only `inspect`, `status`, and `cases` sessions run no migrations and reject
mutations. State-changing commands open the same supported APP connection for
writing.

Human-readable output is the default. Add `--json` to any command for structured
success or failure output; failures still exit non-zero. `schedule run-now`
accepts durable work but does not execute it, and `bootstrap apply` completes
durable activation but does not prove that Action Delivery finished.
`bootstrap approve-all` is a review-only convenience command that accepts
definite proposals without replacing prior operator decisions or choosing
ambiguous candidates. It does not require `--confirm`, activate Bootstrap, or
emit Actions; unresolved cases still require individual review before
`bootstrap apply --confirm`.

For the complete command surface, exact required options, confirmation rules,
JSON and exit behavior, and practical schedule/Bootstrap examples, use the
[Sync CLI command reference](../../docs/technical/cli-commands.md).

## Bootstrap review safety

Copy the Bootstrap Run ID, source and target snapshot IDs, and revision from the
same current `status` output when the command must be tied to that display.
Review commands require a reviewer and non-blank reason. The Operator Service
always uses an authoritative revision; an explicitly supplied `--revision`
adds a check against the earlier display. Stale revisions or evidence are
rejected rather than applied to newer state.

For direct state inspection, use the
[read-only APP Database query guide](../../docs/technical/database-queries.md).
Do not approve, reject, refresh, classify, activate, replay, force, or recover
operations with SQL. Delivery retry and worker lease recovery remain
worker-owned.

Changing `APP_CONNECTION_TYPE` to a fresh remote database does not transfer APP
history from the prior SQLite file. Automatic SQLite-to-remote APP data transfer
is deferred; use an explicit reviewed migration or restore plan before startup.

## Documentation

- [Sync CLI command reference](../../docs/technical/cli-commands.md)
- [Poll and Sync lifecycle](../../docs/technical/polling-and-sync.md)
- [Runtime operations](../../docs/technical/runtime.md)
- [Read-only APP Database queries](../../docs/technical/database-queries.md)
- [Architecture](../../docs/technical/architecture.md)
