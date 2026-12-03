# Bridgekit HR/Learning Client Project

This private npm workspace owns the HR/Learning Integration Definition, Client
Business, APP repositories and migrations, environment composition, and
Cornerstone Drivers used by the root Bridgekit compatibility CLI.

It is intentionally not published. Client production modules consume only the
package roots of `@niceandjunky/bridgekit-engine` and
`@niceandjunky/bridgekit-baseline`; Engine and Baseline do not depend on this
workspace.

The workspace participates in the coordinated `0.2.0` build but remains
private. The root `bridgekit` compatibility package bundles this workspace so
existing HR/Learning runtime consumers continue to work. Other Client Projects
must install and compose the public Engine and Baseline packages directly.

## Bootstrap operator CLI

The CLI inspects and refreshes the `hr-employees-learning` Sync Bootstrap
lifecycle stored in the APP Database. It is a thin presentation adapter: it
parses operator input, composes the concrete HR/Learning process contribution,
formats safe summaries, and converts failures into exit codes.

The reusable boundary is Engine-owned:

- `SyncBootstrapOperatorService` owns process-parameterized run selection and
  status/case composition.
- `SyncBootstrapInspectionPersistence` exposes purpose-specific operator DTOs.
- The Engine SQLite Persistence Adapter owns all SQL, schema knowledge, and
  read-only connection construction (`readonly` and `fileMustExist`).

The read-only inspection factory never runs migrations or creates a missing
database. It accepts no raw SQL or broad database handle, and the CLI never
imports a database driver. A future frontend can reuse the Operator Service and
Persistence Port without reusing terminal formatting or APP Database details.

Build the workspace, then point the CLI at the engine's APP Database:

```sh
npm run build --workspace @niceandjunky/bridgekit-example

APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run bootstrap --workspace @niceandjunky/bridgekit-example -- status

APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run bootstrap --workspace @niceandjunky/bridgekit-example -- cases

HR_CONNECTION_TYPE=sqlite \
HR_CONNECTION_STRING=.data/hr.db \
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run bootstrap --workspace @niceandjunky/bridgekit-example -- \
  refresh --source

LEARNING_CONNECTION_TYPE=api \
LEARNING_API_URL=https://learning.example.com \
LEARNING_API_TOKEN=replace-me \
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run bootstrap --workspace @niceandjunky/bridgekit-example -- \
  refresh --target
```

Inspection commands accept `--bootstrap-run-id <id>` to inspect a specific run.
Refresh accepts the same selector, but rejects a run that is not the latest
`hr-employees-learning` run:

```sh
npm run bootstrap --workspace @niceandjunky/bridgekit-example -- \
  status --bootstrap-run-id 1a2b3c

npm run bootstrap --workspace @niceandjunky/bridgekit-example -- \
  refresh --source --bootstrap-run-id 1a2b3c
```

Run selection: with `--bootstrap-run-id` the CLI resolves exactly that run and
fails if it does not exist. Without it, the CLI deterministically selects the
latest `hr-employees-learning` Bootstrap run by `started_at`, breaking ties by
row insertion order, and fails clearly when no run exists.

`bootstrap status` reports the selected run, its lifecycle phase, process,
source and target snapshot IDs, review case counts, schedule state, and the
next due time. `bootstrap cases` lists only the selected run's current review
cases (reason, outcome, state, candidate record IDs, snapshot status, and
proposal kind). Raw Employee payloads are never printed. Misconfigured APP
connections, missing runs, and malformed Bootstrap data exit non-zero with an
actionable message.

`bootstrap refresh --source` repolls HR while retaining the Learning snapshot
ID. `bootstrap refresh --target` repolls Learning while retaining the HR
snapshot ID. Both commands recalculate outcomes and current review proposals,
preserve prior approvals only when the persisted evidence and proposals remain
unchanged, and report a concise before/after snapshot and review summary.

Refresh is intentionally limited to the latest run in `AWAITING_REVIEW` or
`AWAITING_ACTIVATION`. Historical runs, activated `SUCCESS` runs, failed runs,
and an in-progress Bootstrap cannot be refreshed. Configure only the external
system connection for the selected side; the opposite snapshot is read from the
APP Database and is not repolled.

## Documentation

For full architectural guides, schemas, worker mechanics, and starter templates,
see the [Bridgekit Documentation](https://github.com/niceandjunky/bridgekit).
