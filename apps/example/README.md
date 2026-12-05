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

## Sync operator CLI

The `sync` CLI controls registered Sync schedules and inspects or advances the
`hr-employees-learning` Sync Bootstrap lifecycle stored in the APP Database.
It is a thin presentation adapter: it parses operator input, composes the
concrete HR/Learning process contribution, formats safe summaries, and converts
failures into exit codes.

The reusable boundary is Engine-owned:

- `SyncBootstrapOperatorService` owns process-parameterized run selection and
  status/case composition.
- `SyncScheduleOperatorService` owns schedule inspection, enable/disable
  transitions, and durable manual-run acceptance.
- `SyncPersistenceModule` exposes inspection and mutation through one
  revision-bearing command seam.
- The Engine SQLite Persistence Adapter owns all SQL, schema knowledge, and
  connection construction.

The generic persistence opener can select a read-only connection for
inspection; that mode never runs migrations or creates a missing database. It
returns the same Sync persistence seam and accepts no raw SQL or broad database
handle. The CLI never imports a database driver. A future frontend can reuse the
Operator Service and Sync persistence module without reusing terminal
formatting or APP Database details.

Build the workspace, then point the CLI at the engine's APP Database:

```sh
npm run build --workspace @niceandjunky/bridgekit-example

APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule inspect --process hr-employees-learning

APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap status --process hr-employees-learning

APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap cases --process hr-employees-learning

HR_CONNECTION_TYPE=sqlite \
HR_CONNECTION_STRING=.data/hr.db \
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap refresh --process hr-employees-learning --source

LEARNING_CONNECTION_TYPE=api \
LEARNING_API_URL=https://learning.example.com \
LEARNING_API_TOKEN=replace-me \
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap refresh --process hr-employees-learning --target
```

Every lifecycle command requires an explicit `--process <name>`. Schedule
operators can enable a registered schedule or disable it with `--confirm`.
`run-now` durably records and accepts a manual occurrence without becoming a
substitute worker; disabled, Bootstrap-gated, or already-active schedules fail
without changing state.

```sh
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule enable --process hr-employees-learning

APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule disable --process hr-employees-learning --confirm

APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule run-now --process hr-employees-learning
```

Human-readable text is the default. Add `--json` to any command for structured
success or failure output; command failures still exit non-zero.

Inspection commands accept `--bootstrap-run-id <id>` to inspect a specific run.
Refresh accepts the same selector, but rejects a run that is not the latest
`hr-employees-learning` run:

```sh
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap status --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c

npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap refresh --process hr-employees-learning \
  --source --bootstrap-run-id 1a2b3c
```

Run selection: with `--bootstrap-run-id` the CLI resolves exactly that run and
fails if it does not exist. Without it, the CLI deterministically selects the
latest `hr-employees-learning` Bootstrap run by `started_at`, breaking ties by
row insertion order, and fails clearly when no run exists.

`sync bootstrap status` reports the selected run, its lifecycle phase, process,
source and target snapshot IDs, review case counts, schedule state, and the
next due time. `sync bootstrap cases` lists only the selected run's current review
cases (reason, outcome, state, candidate record IDs, snapshot status, and
proposal kind). Raw Employee payloads are never printed. Misconfigured APP
connections, missing runs, and malformed Bootstrap data exit non-zero with an
actionable message.

`sync bootstrap refresh --source` repolls HR while retaining the Learning snapshot
ID. `sync bootstrap refresh --target` repolls Learning while retaining the HR
snapshot ID. Both commands recalculate outcomes and current review proposals,
preserve prior approvals only when the persisted evidence and proposals remain
unchanged, and report a concise before/after snapshot and review summary.

Refresh is intentionally limited to the latest run in `AWAITING_REVIEW` or
`AWAITING_ACTIVATION`. Historical runs, activated `SUCCESS` runs, failed runs,
and an in-progress Bootstrap cannot be refreshed. Configure only the external
system connection for the selected side; the opposite snapshot is read from the
APP Database and is not repolled.

Review commands always submit the source and target snapshot IDs displayed by
the current `status` command. This prevents a stale browser or terminal review
from deciding against records that have since been refreshed. Reviewer identity
and a non-blank reason are mandatory for every decision.

For a one-to-one case, approve the exact generated System Record ID pairing:

```sh
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap approve --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c \
  --source-system-record-id 9 \
  --target-system-record-id learning-generated-9 \
  --source-snapshot-id poll-source-123 \
  --target-snapshot-id poll-target-456 \
  --reviewer operator@example.com \
  --reason "Verified the generated record IDs in HR and Learning."
```

For a multi-candidate case, approve no more than one pairing and explicitly
reject every other candidate. The command reports the pairings still requiring
a decision after each operation:

```sh
# Select candidate A as the pairing.
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap approve --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c \
  --source-system-record-id 9 \
  --target-system-record-id learning-generated-9-a \
  --source-snapshot-id poll-source-123 \
  --target-snapshot-id poll-target-456 \
  --reviewer operator@example.com \
  --reason "Candidate A is the same employee."

# Reject each unselected candidate.
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap reject --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c \
  --source-system-record-id 9 \
  --target-system-record-id learning-generated-9-b \
  --source-snapshot-id poll-source-123 \
  --target-snapshot-id poll-target-456 \
  --reviewer operator@example.com \
  --reason "Candidate B is a different employee."
```

If no candidate is correct, reject every candidate rather than approving one.
A target-only record can instead be approved as unmanaged:

```sh
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap classify --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c \
  --target-system-record-id learning-only-9 \
  --classification UNMANAGED \
  --source-snapshot-id poll-source-123 \
  --target-snapshot-id poll-target-456 \
  --reviewer operator@example.com \
  --reason "Learning owns this employee outside this sync process."
```

After every current required case has a valid decision, the run advances to
`AWAITING_ACTIVATION`. Apply that exact reviewed snapshot pair with a non-negative
maximum age in milliseconds. `--confirm` is mandatory; the command never applies
implicitly in non-interactive use:

```sh
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap apply --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c \
  --source-snapshot-id poll-source-123 \
  --target-snapshot-id poll-target-456 \
  --maximum-snapshot-age-ms 86400000 \
  --reviewer operator@example.com \
  --reason "Approved the reviewed HR and Learning snapshots." \
  --confirm
```

Activation fails closed if review cases remain unresolved, either snapshot ID
has changed, the snapshots exceed the supplied age, or the run is not the latest
run in `AWAITING_REVIEW` or `AWAITING_ACTIVATION`. The Engine Operator Service
delegates entity-specific activation to the registered Sync Bootstrap Process;
the process materializes canonical identities, mappings, desired projections,
the activation Trigger, and approved Actions in one transaction. The CLI does
not update Bootstrap status or create TAR rows directly.

The apply summary reports the run and snapshot IDs, activation Trigger ID,
Action count, current Bootstrap delivery status, and schedule state/next due
time. Delivery proceeds through the normal Action Delivery worker. Run
`sync bootstrap status --process <name> --bootstrap-run-id <id>` to inspect the lifecycle after apply;
raw Employee payloads are never printed.

Each review command prints the selected run's phase and current review summary.

## Documentation

For full architectural guides, schemas, worker mechanics, and starter templates,
see the [Bridgekit Documentation](https://github.com/niceandjunky/bridgekit).
