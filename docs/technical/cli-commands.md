# Sync CLI Command Reference

> **Audience:** Operators controlling registered Sync Processes and reviewing
> Sync Bootstrap evidence.

The canonical package entry point is:

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- <command>
```

That npm script loads the repository-root `.env` file when present, using Node's
`--env-file-if-exists` support. Values already present in the process
environment take precedence. A missing file is tolerated, while an existing
file that Node cannot load fails startup. `.env` syntax is interpreted using
Node's native parser. Direct invocation of the compiled CLI, or programmatic use
of `runSyncCli(...)`, remains file-agnostic and reads only the environment
supplied by the caller.

The CLI is an operator presentation adapter over Engine-owned services. It does
not run a worker, edit delivery state, replay Actions, or issue direct SQL.

## Prerequisites

Build the Client Project before using the command:

```bash
npm run build --workspace @niceandjunky/bridgekit-example
```

Every command requires an existing APP Database. These values may be provided
by the root `.env` file or by the process environment:

```text
APP_CONNECTION_TYPE=sqlite
APP_CONNECTION_STRING=.data/app.db
```

The APP Connection Type may be `sqlite`, `mysql`, `mariadb`, or `postgres`;
`postgresql` is accepted and normalized to `postgres`. Remote connections use a
complete URL containing host, database, username, and password plus the
matching `APP_TLS_*` and `APP_POOL_*` settings. Supported minimum servers are
PostgreSQL 16, MySQL 8.0, and MariaDB 10.11.

Inspection opens the APP Database read-only, runs no migrations, and rejects
mutations. State-changing commands open it for writing. A SQLite path identifies
the existing file; `:memory:` is rejected because the CLI cannot inspect the
Engine process's in-memory state. A remote APP Database must already be
reachable and migrated by the normal runtime before inspection.

The read-only CLI does not reconstruct missing history, copy another database,
or transfer an SQLite APP Database to a remote target. Changing the configured
APP connection to a fresh database does not make it an equivalent history.

All lifecycle commands require an explicitly registered
`--process <name>`. There is no implicit default process.

In the examples, the concrete registered process is:

```text
hr-employees-learning
```

That name belongs to the example Client Project. Commands and lifecycle rules
are generic; another Client Project can register a different process name.

## Output and exit behavior

Human-readable output is the default. Successful commands exit with status `0`;
command failures exit with status `1`.

Add `--json` to any command for one JSON document:

```json
{"ok":true,"command":"schedule inspect","processName":"example-sync","result":{}}
```

Failures always contain `ok: false` and an `error`. The attempted command is
included when execution has reached an operation-level failure:

```json
{"ok":false,"command":"schedule run-now","error":"actionable failure message"}
```

Parsing, route validation, and command-specific precondition failures can omit
`command`:

```json
{"ok":false,"error":"Every sync command requires --process <name>"}
```

Without `--json`, failures write the error and command usage to standard error.
The CLI never converts an invalid input, stale evidence, unavailable
precondition, or ineligible operation into a success-shaped no-op.

## Schedule commands

Schedule commands are a presentation boundary over the public Sync Persistence
schedule operations. They do not construct a worker lease or compose claim,
heartbeat, phase, or retry-release steps.

### `schedule inspect`

Report enabled state, recurrence and time zone, due state, next due time, active
Sync Run, and Bootstrap gate for one registered process. When the latest run is
in `AWAITING_START`, human output and `--json` identify that phase and the exact
`sync bootstrap start` command that releases it for later worker polling.

```bash
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule inspect --process hr-employees-learning
```

Required options:

- `--process <name>`

### `schedule enable`

Enable a registered schedule. Enabling while Bootstrap is still required
records the operator's intent but does not make the Bootstrap gate claimable.

```bash
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule enable --process hr-employees-learning
```

Required options:

- `--process <name>`

### `schedule disable`

Disable future schedule claims. `--confirm` is mandatory.

```bash
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule disable --process hr-employees-learning --confirm
```

Required options:

- `--process <name>`
- `--confirm`

Omitting `--confirm` exits non-zero and does not change the schedule.

### `schedule run-now`

Durably request a manual Sync occurrence. A successful response contains the
accepted Sync Run ID, Trigger ID, and occurrence timestamp.

```bash
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule run-now --process hr-employees-learning
```

Required options:

- `--process <name>`

Acceptance means the occurrence was durably created and is ready for a worker.
It does **not** mean the worker claimed it, polling completed, all Actions
finished, or external delivery succeeded. Inspect the Sync Run and TAR records
for progress.

The command fails non-zero without changing state when the schedule is not
registered, is disabled, is blocked by Bootstrap, or already has an active Sync
Run.

## Bootstrap commands

Follow the [Sync Bootstrap operator
runbook](./runtime.md#sync-bootstrap-operator-runbook) for workflow order from
initial inspection through terminal Action Delivery observation. This
reference remains authoritative for each command's options, confirmation, JSON,
and exit behavior.

Bootstrap command output contains identifiers, counts, and state. It does not
print raw Employee or external System payloads.

The CLI is a presentation adapter over `SyncBootstrapOperatorService.execute`.
It submits one typed `STATUS`, `CASES`, `START`, `REFRESH`, `REVIEW`,
`APPROVE_ALL`, or `ACTIVATE` command and preserves the Engine's tagged semantic
outcome. Individual approval, rejection, and Destination-only classification
are decisions within `REVIEW`; `APPROVE_ALL` remains the distinct bulk proposal
acceptance intent. Human-readable and JSON output include the same result;
argument parsing and presentation do not reinterpret Bootstrap state. The
Client Project's Bootstrap polling or activation contribution is not called by
the presentation command.

Unless `--bootstrap-run-id <id>` is supplied, `status` and `cases` select the
latest run for the named process. Refresh, review, and apply operate on a
selected current run and reject a historical or stale selection. Inspect the
latest status before every mutation.

### `bootstrap status`

Report phase, Sync Run, source and target snapshot IDs, case counts, schedule
state, revision, and delivery status.

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap status --process hr-employees-learning
```

Required options:

- `--process <name>`

Optional options:

- `--bootstrap-run-id <id>` selects one exact run
- `--json`

When the selected phase is `AWAITING_START`, the output includes an actionable
start command. When the selected phase is `BOOTSTRAPPING`, the output instead
includes `WAIT_FOR_WORKER` guidance: the start transition is complete, an
existing worker owns polling, and the CLI did not poll inline. The guidance
contains the exact `bootstrap status` command for the same run and identifies
the expected next review-ready or failure phases. Poll `status` until that
phase changes at `PROCESSING_INTERVAL_SECONDS` (10 seconds by default); running
`bootstrap start` again is not recovery behavior.

After activation, `status` includes `triggerId`, `actionCount`, `actionCounts`,
and `deliveryStatus`. The `actionCounts` object always reports `pending`,
`processing`, `success`, and `failed`. These fields provide one operator-safe
summary from durable Action creation through worker delivery. `PENDING` means
activation persisted work for a later delivery attempt; `SUCCESS` means the
recorded Actions completed successfully; `FAILED` keeps the failure visible for
normal worker recovery and diagnosis.

### `bootstrap start`

Commit the selected `AWAITING_START` run's transition to `BOOTSTRAPPING` so an
existing worker can perform polling later:

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap start --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c \
  --revision d34db33f
```

Required options:

- `--process <name>`

Optional options:

- `--bootstrap-run-id <id>` selects only that exact run
- `--revision <revision>` guards the inspected state
- `--json`

Without `--bootstrap-run-id`, the latest run is selected. An explicit ID never
silently retargets to a newer run. Invoking `start` is the confirmation; there
is no `--confirm` option.

Success exits zero and identifies the process, Bootstrap Run ID, previous
phase, committed phase, and committed revision. It also returns
`WAIT_FOR_WORKER` guidance with an exact `bootstrap status` command. JSON returns
the same transition as one document:

```json
{"ok":true,"command":"bootstrap start","processName":"hr-employees-learning","result":{"previousPhase":"AWAITING_START","phase":"BOOTSTRAPPING","bootstrapRunId":"1a2b3c","revision":"a1b2c3d4","guidance":{"action":"WAIT_FOR_WORKER","command":"sync bootstrap status --process hr-employees-learning --bootstrap-run-id 1a2b3c","nextPhases":["AWAITING_REVIEW","AWAITING_ACTIVATION","FAILED"]}}}
```

Start fails closed with a tagged non-zero JSON failure for a missing,
historical, stale-revision, concurrently changed, invalid-command, or
wrong-phase request. It does not poll either System, invoke a Client Project
contribution, or perform `BOOTSTRAPPING` work inline. A successful start
returns actionable `BOOTSTRAPPING` guidance for subsequent `bootstrap status`
inspection of the exact run.

### `bootstrap cases`

List the selected run's current review cases, including state, reason, outcome,
candidate record IDs, snapshot status, and proposal kind. Every case includes a
`pairings` collection whose entries identify `sourceSystemRecordId` and
`targetSystemRecordId` explicitly. A Destination-only case has an empty
`pairings` collection. Human-readable output renders every candidate pairing as
an explicit Source System record ID and Destination System record ID. An OPEN
Destination-only `UNMANAGED` outcome is labeled as proposed; an explicitly
classified case is no longer labeled proposed. Every case also has a stable
`caseGroupId`. Cases that describe the same Source-to-Destination pairing from
opposite System perspectives share that group ID, while remaining distinct case
records. Resolve mapping conflicts from the explicit Source-to-Destination
pairing summary, not by inferring Source or Destination roles from candidate
IDs or case-group membership.

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap cases --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c
```

Required options:

- `--process <name>`

Optional options:

- `--bootstrap-run-id <id>`
- `--json`

### `bootstrap refresh`

Repoll exactly one side and retain the opposite snapshot:

```bash
HR_CONNECTION_TYPE=sqlite \
HR_CONNECTION_STRING=.data/hr.db \
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap refresh --process hr-employees-learning --source
```

Use `--target` instead to repoll the Destination System:

```bash
LEARNING_CONNECTION_TYPE=api \
LEARNING_API_URL=https://learning.example.com \
LEARNING_API_TOKEN=replace-me \
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap refresh --process hr-employees-learning --target
```

Required options:

- `--process <name>`
- exactly one of `--source` or `--target`
- connection variables for only the selected side

Optional options:

- `--bootstrap-run-id <id>`
- `--revision <revision>` from the inspected current state
- `--json`

Refresh is accepted only for the latest run in `AWAITING_REVIEW` or
`AWAITING_ACTIVATION`. It fails for activated, failed, historical, or in-progress
runs. A changed snapshot or proposal invalidates affected prior decisions.
Inspect status and cases again after refresh.

### `bootstrap approve`

Approve one exact Source-to-Destination System Record ID pairing:

```bash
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
  --reason "Verified the generated record IDs in both systems."
```

Required options:

- `--process <name>`
- `--source-system-record-id <id>`
- `--target-system-record-id <id>`
- `--source-snapshot-id <id>`
- `--target-snapshot-id <id>`
- `--reviewer <identity>`
- `--reason <text>`

Optional options:

- `--bootstrap-run-id <id>`
- `--revision <revision>`
- `--json`

A successful approval or rejection reports `resolvedCaseCount`. This count can
be greater than one when the exact pairing decision resolves multiple linked
case records in the same group; it is a resolution summary, not permission to
approve additional candidate pairings. Multi-candidate cases still require at
most one approval and rejection of every unselected candidate.

### `bootstrap reject`

Reject one exact candidate pairing. For a multi-candidate case, approve at most
one pairing and reject every other candidate.

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap reject --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c \
  --source-system-record-id 9 \
  --target-system-record-id learning-generated-9-b \
  --source-snapshot-id poll-source-123 \
  --target-snapshot-id poll-target-456 \
  --reviewer operator@example.com \
  --reason "Candidate B is not the source employee."
```

It uses the same required and optional options as `bootstrap approve`.

### `bootstrap classify`

Classify a Destination-only record. The only Current classification is
`UNMANAGED`. An OPEN Destination-only `UNMANAGED` case is proposed until this
command explicitly records the classification; it is not a completed Bootstrap
Review Decision merely because the proposal is present.

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap classify --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c \
  --target-system-record-id learning-only-9 \
  --classification UNMANAGED \
  --source-snapshot-id poll-source-123 \
  --target-snapshot-id poll-target-456 \
  --reviewer operator@example.com \
  --reason "The destination record is outside this process."
```

Required options:

- `--process <name>`
- `--target-system-record-id <id>`
- `--classification UNMANAGED`
- `--source-snapshot-id <id>`
- `--target-snapshot-id <id>`
- `--reviewer <identity>`
- `--reason <text>`

Optional options:

- `--bootstrap-run-id <id>`
- `--revision <revision>`
- `--json`

### `bootstrap approve-all`

Accept every current, definite Bootstrap proposal that has no current operator
decision:

```bash
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap approve-all --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c \
  --source-snapshot-id poll-source-123 \
  --target-snapshot-id poll-target-456 \
  --reviewer operator@example.com \
  --reason "Accept the definite Bootstrap proposals from this snapshot pair."
```

Required options:

- `--process <name>`
- `--source-snapshot-id <id>`
- `--target-snapshot-id <id>`
- `--reviewer <identity>`
- `--reason <text>`

Optional options:

- `--bootstrap-run-id <id>`
- `--revision <revision>`
- `--json`

This command is review-only. It accepts one-candidate mappings, Planned Create
and Auto Match proposals, and Destination-only `UNMANAGED` proposals. It does
not choose among multiple candidate pairings and leaves proposal groups with an
active user decision unchanged. Ambiguous groups are skipped and reported.
Acceptance is atomic for stale, invalid, or concurrent evidence: a rejected
invocation never reports a partial success.

`--confirm` is not used by `bootstrap approve-all`. The operation does not
perform Bootstrap Activation or emit Actions; `bootstrap apply --confirm`
remains the explicit activation step.

Human and JSON output report the accepted proposal-group count, accepted counts
by proposal kind, user-decided and ambiguous skip counts, and the resulting
operator evidence under `after.status` and `after.cases`. Ambiguous and
previously decided proposal groups remain unchanged. If unresolved cases
remain, operators must review them individually before activation:

```json
{"ok":true,"command":"bootstrap approve-all","processName":"hr-employees-learning","result":{"acceptedProposalGroupCount":3,"acceptedCounts":{"autoMatches":1,"plannedCreates":1,"oneCandidateMappings":1,"unmanaged":0},"userDecidedSkipCount":2,"ambiguousSkipCount":1,"after":{"status":{"phase":"AWAITING_REVIEW"},"cases":{}}}}
```

### `bootstrap apply`

Activate one fully reviewed snapshot pair. `--confirm` is mandatory.

```bash
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  bootstrap apply --process hr-employees-learning \
  --bootstrap-run-id 1a2b3c \
  --source-snapshot-id poll-source-123 \
  --target-snapshot-id poll-target-456 \
  --maximum-snapshot-age-ms 86400000 \
  --reviewer operator@example.com \
  --reason "Approved the reviewed snapshot pair." \
  --confirm
```

Required options:

- `--process <name>`
- `--source-snapshot-id <id>`
- `--target-snapshot-id <id>`
- `--maximum-snapshot-age-ms <non-negative integer>`
- `--reviewer <identity>`
- `--reason <text>`
- `--confirm`

Optional options:

- `--bootstrap-run-id <id>`
- `--revision <revision>`
- `--json`

Apply fails closed for unresolved cases, stale revision or snapshot IDs,
over-age evidence, an inapplicable phase, or a run that is not the latest active
Bootstrap Run. The typed operator outcomes distinguish `MISSING_RUN`,
`INVALID_COMMAND`, `STALE_REVISION`, `STALE_EVIDENCE`, `OVER_AGE_EVIDENCE`,
`UNRESOLVED_REVIEW`, `INVALID_PHASE`, and `UNKNOWN_FAILURE`; the CLI maps
every failed outcome to a non-zero exit and includes its `failure` tag in JSON
output. Unknown failures retain their original message and error rather than
becoming a successful or zero-change result.

A successful activation result means the approved aggregate and durable TAR
Trigger are present, includes the Action count, source and target snapshot
IDs, delivery status, and restored schedule, and means those values were
materialized in one Engine-owned transaction. Action Delivery can still be
`PENDING`, `FAILED`, or require worker retry. Re-run `bootstrap status` for the
same run to observe the persisted Trigger ID, total and per-status Action
counts, and aggregate delivery status until delivery reaches a terminal state.
Poll at `PROCESSING_INTERVAL_SECONDS` (10 seconds by default) and use the exact
status command returned for the run. The successful Bootstrap Activation
result, Bootstrap Review Approval or Classification, and terminal Action
Delivery result are separate milestones.

## Review safety

Copy `source-snapshot-id`, `target-snapshot-id`, and run ID from the same
current inspection. Every review includes a reviewer and non-blank reason.

The Operator Service always submits the authoritative inspection revision to
the Engine. `--revision` is optional presentation input for checking that a
mutation is still based on an earlier displayed inspection. The Engine checks
exact evidence identity and rejects stale work either way.

Do not simulate or recover CLI operations with direct `UPDATE`, `INSERT`, or
`DELETE` statements. Use [read-only APP Database queries](./database-queries.md)
only to inspect state. Worker recovery, retry, and Action Delivery remain
worker-owned.
