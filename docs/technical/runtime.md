# Bridgekit Runtime

> **Audience:** Engineers and operators responsible for running, configuring, and debugging Bridgekit.
>
> This document owns startup, APP Database, worker lifecycle, configuration, and shutdown. The [webhook contract](./webhooks.md) owns the HTTP request and response surface.

## Startup

`npm start` runs the compiled server. Environment and system configuration are
validated before the APP Database is opened and migrated. APP Database
initialization failure stops startup.

Both `npm run dev` and `npm start` load `.env` from the repository root when
present, using Node's `--env-file-if-exists` support. `npm run dev` additionally
uses Node's watch mode. Values already supplied by the process environment take
precedence over values in `.env`; a missing file is tolerated, while an
existing file that Node cannot load fails startup. `.env` syntax is interpreted
using Node's native parser.

This is launch-script behavior, not Engine or Client Project behavior.
Production deployments should continue to provide configuration through their
runtime environment. Direct `node dist/server.js` invocation and reusable
Engine or Client Project APIs do not discover `.env` files independently.

The Sync operator CLI has a separate npm launch surface in the Client Project.
Treat changes to launch-environment loading as one contract covering the root
`dev` and `start` scripts and the Client Project `sync` script. Use the
[Sync CLI reference](./cli-commands.md) for its canonical command and behavior.

Bootstrap validates the system registry, synchronization policies, System Connections, and host entity-persistence contribution. It runs engine migrations first, then applies host entity migrations in declared dependency order, and validates registry-to-schema compatibility before external connections or workers initialize. External System connections are optional. Missing connections are valid at startup; Action Delivery fails explicitly until the destination System Connection and matching Action Delivery Driver are available. Configured external database destinations are opened through the supplied Database Adapter factory and health-checked without making an external database failure fatal to an otherwise valid Engine.

**Current:** the Engine package exposes one construction/start/stop lifecycle:

```ts
const runtimeHost = new FastifyBreeRuntimeHost({ host: '0.0.0.0', port: 3000 });
const engine = createEngine(configuration, runtimeHost);
await engine.start();
await engine.stop();
```

Engine Configuration policy selects a runtime role of `all`, `http`, or
`workers`; the default is `all`. The roles permit separate HTTP and worker
processes while retaining one package and one configuration model. The Engine
core depends on the framework-neutral `EngineRuntimeHost` contract and receives
routes and job descriptors through that boundary. `FastifyBreeRuntimeHost` is
the standard adapter and combined startup cleans up all initialized resources
if HTTP or worker startup fails.
See the [standard runtime boundary](./architecture.md#runtime-boundary)
for the accepted ownership model.

Phase 2.3 physically moved the production Engine runtime into
`@niceandjunky/bridgekit-engine`. Phase 2.5 then moved the HR/Learning Client
Project and Vendor Drivers into the private
`@niceandjunky/bridgekit-example` workspace and generic transport
primitives into `@niceandjunky/bridgekit-baseline`. The production Engine
imports are host-neutral, and the package roots enforce the composition
boundary. The component map and generic process are described in the
[technical architecture](./architecture.md), and coordinated public release
policy is described in the [package release guide](./package-release.md).

External Client Projects require Node.js 22.18.0 or newer and install the scoped
Engine and Baseline package roots. The private repository root composes the
current HR/Learning example for local operation. New Client Projects install
and compose the public scoped packages directly.

Fastify and Bree remain owned by the Engine's standard runtime adapter.
Client Projects compose that adapter explicitly but do not install it
separately, receive framework-owned runtime objects, attach unrelated HTTP
routes, or register raw Bree jobs. The public host contract permits alternate
composition without exposing framework objects as Client Project extension
points.

The Configuration model accepts `sqlite`, `mysql`, `mariadb`, and canonical
`postgres` APP Connections, plus the input alias `postgresql`. The Current
APP Database runtime supports SQLite, PostgreSQL 16, MySQL 8.0, and MariaDB
10.11. `api` is never valid for APP. Higher-level code uses `AppPersistence`
or its asynchronous facade; driver construction and migrations remain inside
APP persistence.

## Configuration

Engine-owned composition accepts one explicit `EngineConfiguration` with runtime
policy, APP Database Configuration, external System Connections, and one
Integration Definition. `defineEngineConfiguration` validates the declaration
without consulting the process environment, global registries, or filesystem
discovery. Callback-bearing capabilities and sync processes are supplied through
explicit module references so the configuration remains serializable. Explicit
composition retains unavailable external destinations as runtime states rather
than rejecting the Integration Definition.

Database Connections use one complete `connectionString`. Remote URLs must
match the selected Connection Type and include a host, database, username, and
password. `postgresql` normalizes to `postgres`. Remote database configuration
also accepts typed TLS and pool policies; URL parameters cannot override those
policies. The default pool is 5 connections, 5000 ms for acquisition, and
30000 ms for idle closure per long-lived process or worker.

Configuration distinguishes four database terms. A **Connection Type** is the
validated selected capability; a **Database Dialect** is its normalized SQL
family; a **Database Adapter** is the Baseline asynchronous session opened from
that connection; and an **Action Delivery Driver** is the Client-owned
destination operation that may compose that session. These are separate
boundaries even when all four refer to the same external System connection.

APP connection failure, migration failure, or schema incompatibility is fatal
to startup, and Bridgekit does not fall back to another database. External
connection failure is recorded as unavailable without invalidating an
otherwise valid Engine startup; later delivery reports an explicit Result
failure. Unsupported Connection Types and incomplete or cross-branch
configuration fail before any connection is opened.

External database connections use the same normalized Database Session
contract as the APP Database, including dialect identity, asynchronous
execution and transactions, normalized health, and explicit close. The Engine
holds long-lived external sessions for lifecycle health and shutdown; isolated
workers open and close their own sessions for each run. Database Driver
factories receive a normalized session rather than a vendor client, and
Client-owned Drivers remain the only external boundary that contributes
System-specific SQL.

The isolated Sync worker reuses the same Database Session lifecycle for
Client-owned polling processes. The normalized sessions are supplied through
the process runtime context; generic sync orchestration does not construct
external SQL.

The private local runtime maps environment variables at startup. Start from
`.env.example` and supply:

| Variable | Current default | Ownership |
| --- | --- | --- |
| `APP_CONNECTION_TYPE` | Required | `sqlite`, `postgres` (or normalized `postgresql`), `mysql`, or `mariadb` |
| `APP_CONNECTION_STRING` | Required | SQLite path or complete remote database URL |
| `<SYSTEM>_CONNECTION_TYPE` | none | Optional `sqlite`, `mysql`, `mariadb`, `postgres`, `postgresql`, or `api` selection |
| `<SYSTEM>_CONNECTION_STRING` | Branch-required | Existing SQLite file or complete remote database URL |
| `<SYSTEM>_API_URL` | Branch-required | Base URL for `api` connections |
| `<SYSTEM>_API_TOKEN` | Branch-required | Bearer token for `api` connections |
| `<SYSTEM>_TLS_ENABLED` | `false` | Enable structured remote database TLS |
| `<SYSTEM>_TLS_REJECT_UNAUTHORIZED` | `true` | Verify the remote database certificate when TLS is enabled |
| `<SYSTEM>_TLS_CA_FILE` | none | CA certificate file path |
| `<SYSTEM>_TLS_CERT_FILE` / `<SYSTEM>_TLS_KEY_FILE` | none | Paired client certificate and key file paths |
| `<SYSTEM>_TLS_SERVER_NAME` | none | TLS server name |
| `<SYSTEM>_POOL_MAX_CONNECTIONS` | `5` | Maximum connections per process or worker pool |
| `<SYSTEM>_POOL_ACQUISITION_TIMEOUT_MS` | `5000` | Pool acquisition timeout |
| `<SYSTEM>_POOL_IDLE_TIMEOUT_MS` | `30000` | Pool idle connection timeout |
| `NODE_ENV` | `development` | `development`, `production`, or `test` |
| `PORT` | `3000` | Fastify listener |
| `PROCESSING_INTERVAL_SECONDS` | `10` | Trigger Processing and Action Delivery schedule, in seconds |
| `TRIGGER_PROCESSING_MAX_ATTEMPTS` | `3` | Maximum total Trigger Processing attempts, including the initial attempt |
| `ACTION_DELIVERY_MAX_ATTEMPTS` | `3` | Maximum total Action Delivery attempts, including the initial attempt |
| `STUCK_THRESHOLD_SECONDS` | `300` | Validated but not consumed by a Current runtime check |
| `CLEANUP_INTERVAL_SECONDS` | `3600` | Cleanup schedule, in seconds |
| `RETENTION_DAYS` | `30` | APP history retention |
| `SYNC_LOG_RETENTION_DAYS` | `30` | Poll & Sync snapshot and Sync Log retention |
| `MOCK_OUTBOUND` | `true` | Simulated target delivery after Action persistence; set `false` only for intentional live delivery |

Client Project composition maps `NODE_ENV` to the Engine Configuration
`runtimeEnvironment`. When it is `production`, Engine workers suppress routine
per-run informational messages. Startup summaries and warnings/errors remain
visible; routine worker messages remain enabled in development and test.

Webhook authentication variables and signature behavior are defined in the [webhook contract](./webhooks.md).

Relative SQLite paths resolve from the process working directory. Opening an
external SQLite connection can create a missing database file when its parent
directory exists, but Bridgekit never creates or migrates that System's
schema. The System-owned Driver subsequently fails explicitly if required
tables or columns are absent. Configuring the `sqlite` branch requires only
`<SYSTEM>_CONNECTION_STRING`; configuring the `api` branch requires only
`<SYSTEM>_API_URL` and `<SYSTEM>_API_TOKEN`.

The selected branch is exclusive. Variables for the other Connection Type must
be unset or blank; startup rejects populated cross-branch variables. TLS and
pool variables apply only to remote database branches and certificate/key
paths must identify files rather than embed certificate material. An
incomplete selected branch also fails configuration validation before the APP
Database opens. Configuration diagnostics redact connection credentials and
API tokens.

## APP Database

The configured APP Database is authoritative for Triggers, Actions, Results, mappings, retry state, and operational history. Webhook ingestion writes a pending Trigger before returning `202`; Trigger Processing later atomically creates a complete Action set; Action Delivery records target outcomes independently.

The Engine publishes one dialect-neutral asynchronous APP Persistence
Contract. TAR, mapping, Sync, Bootstrap, health, transaction, migration, and
close operations are awaitable. Public Client Project migrations,
repositories, materializers, and transactions use the same `execute(...)`-based
Baseline Database Session contract; the package root no longer publishes the
synchronous SQLite callback object. The Contract does not open database
clients.

Engine APP Persistence Composition is the sole internal owner of APP mode and
Connection Type selection, APP Dialect selection, Baseline Database Session
acquisition and ownership, writable and read-only opening, Sync Persistence
opening, adapter construction, and failure cleanup. It checks deterministic
preconditions before acquisition and uses a supplied session before a supplied
factory, with a serializable session module as the final acquisition fallback.
Dialect APP Persistence Adapters validate the Baseline Database Session Dialect
and initialize matching persistence behavior without acquiring sessions.
SQLite internals, including schema state, migrations, synchronous persistence,
Sync Persistence, and the asynchronous Database Session bridge, remain local to
the SQLite APP Persistence Adapter.

After composition, shared remaining-persistence lifecycle policy is internal
to three Engine modules: identity state owns mapping and projection lifecycle,
Sync lifecycle owns schedule/occurrence/Bootstrap/evidence policy, and retention
owns cleanup eligibility. Adapters still own APP SQL, rows, normalization,
timestamp expressions, transactions, leases, locks, revisions, migrations,
batching, and Database Session behavior. HTTP, workers, and Client Projects use
the established public or registered Engine seams; they do not reproduce these
policies or coordinate storage primitives. The shared semantic suite runs with
SQLite and in the live PostgreSQL, MySQL, and MariaDB release gate.
Retention executes TAR and Sync cleanup through separate Adapter-owned family
transactions. The registered effects surface exposes only normalized candidates
and semantic deletion operations; it does not expose SQL, Dialect identities,
or Driver values to Engine retention policy. Engine Retention classifies every
candidate from complete facts and retains missing, malformed, or unsupported
input. Retained and indeterminate decisions are available to internal
diagnostics without changing public deletion-count result shapes.

If a Database Session is acquired and later setup fails, Composition always
attempts to close it. A cleanup failure does not replace the original setup
error: the setup failure remains primary, and the cleanup failure is retained
as additional context where supported. A successfully opened persistence owns
its session and closes it through the normal persistence close path.

Engine bootstrap and worker production callers import these focused Contract
and Composition modules directly. APP persistence selection and cleanup stay
in Composition; the package root remains the only published Engine extension
surface.

Client Project composition supplies the remote Database Session factory and a
serializable module reference for isolated workers. This preserves Engine
package independence from Baseline while remote connections retain Baseline's
pool, TLS, normalization, and failure classification behavior.

The example Client Project materialises separate `Person` and `Employee` records
with APP-owned UUIDs, lifecycle timestamps, and soft deletion. Only the
registry-declared persistent Person projection and Employee relationships are
stored; inherited Person fields are not copied into the Employee table. Client
Project migrations have independent versions recorded in the entity schema
version table, while legacy name-only records are upgraded in place. Startup
rejects duplicate client migration versions, changed persisted versions, missing
dependencies, and schema drift, and adopts the prior engine-owned migration 14
marker on upgraded databases. Startup fails when these tables drift from the
registry or their required foreign keys are missing.

Entity repositories and materializers are registered alongside those reviewed migrations. Trigger Processing invokes the registered materializer and AppClient invokes the registered repositories; neither public seam embeds new host-specific SQL. APP remains the platform-owned canonical projection and cannot be registered as an external peer System.

System Mappings retain external identifiers separately from canonical UUIDs. A canonical identity and an external identity each have at most one active mapping per entity and System. Replacing either side archives the prior active mapping. Successful source polling archives active mappings for external records absent from the current snapshot; APP identity records remain until their active required mappings and roles have been removed.

SQLite uses the default development path `.data/app.db`. Remote APP Databases
receive the same Engine and Client migration history under a database-level
lock, so concurrent process startup is serialized. PostgreSQL uses
transaction-scoped advisory locks; MySQL 8.0 and MariaDB 10.11 use connection
named locks because their DDL semantics auto-commit.

Read-only Sync Bootstrap inspection is available for SQLite, PostgreSQL,
MySQL, and MariaDB through the same semantic inspection contract. It performs
no migrations, uses a read-only transaction where the Database Session supports
one, and rejects direct or indirectly side-effecting mutation. Dialect-specific
SQL and transaction behavior remain in the persistence adapters; inspection
does not weaken the single Engine-owned Sync Persistence Module seam.

Inspect the selected APP Database with the operator CLI or approved read-only
database tools. Bridgekit does not contact, replicate to, or backfill an
external Core service.

Back up the configured APP Database while Bridgekit is stopped:

```bash
cp .data/app.db .data/app.db.backup.$(date +%Y%m%d-%H%M%S)
```

For PostgreSQL, use the deployment's supported `pg_dump` procedure. For
MySQL-family APP Databases, use a deployment-supported logical backup procedure
compatible with the selected server. Protect connection credentials and dumps
with the same operational controls as the APP Database.

Pending migrations run at startup. Migration 12 removed obsolete Core shipping metadata while preserving TAR, mapping, and retry records.

Automatic transfer of authoritative APP history is not Current. Selecting a
remote APP Database that has no prior Bridgekit history runs a fresh migration
set but does not copy SQLite records, repair an apparently equivalent empty
history, or switch back automatically. Treat an APP target change as an
explicit backup, review, and data-transfer or restore operation. The runtime
must not silently present the new database as a continuation of the old one.

## Operating Sync

The Engine owns the generic Sync lifecycle under
[ADR-0012](../adr/0012-engine-owned-sync-lifecycle.md). Operators control
lifecycle intent through the [canonical Sync CLI](./cli-commands.md) and use
[read-only queries](./database-queries.md) only for inspection. They do not
edit schedule, lease, Bootstrap, mapping, TAR, or retry state directly.

### Inspect and control a schedule

Inspect enabled intent, recurrence, due state, active run, and Bootstrap gate:

```bash
APP_CONNECTION_TYPE=sqlite \
APP_CONNECTION_STRING=.data/app.db \
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule inspect --process hr-employees-learning
```

Enable a registered schedule, or disable future claims with explicit
confirmation:

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule enable --process hr-employees-learning

npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule disable --process hr-employees-learning --confirm
```

A durable `run-now` request creates a Sync Run and Trigger for a later worker
claim:

```bash
npm run sync --workspace @niceandjunky/bridgekit-example -- \
  schedule run-now --process hr-employees-learning
```

The command's exit confirms acceptance, not Sync Run or delivery completion.
Disabled, Bootstrap-gated, missing, or already-active schedules are rejected
without state changes.

These commands call the public Sync Persistence schedule commands directly.
The CLI owns confirmation and presentation only; schedule lifecycle
advancement stays inside the Engine.

### Sync Bootstrap operator runbook

This is the canonical sequence for operators running Sync Bootstrap. It keeps
review resolution, Bootstrap Activation, and Action Delivery completion as
separate milestones. The [CLI reference](./cli-commands.md#bootstrap-commands)
owns each command's options, confirmation, JSON, and exit behavior.

1. **Inspect the schedule and selected Bootstrap Run.** Confirm the process,
   phase, run ID, revision, schedule state, and review counts:

   ```bash
   npm run sync --workspace @niceandjunky/bridgekit-example -- \
     schedule inspect --process hr-employees-learning

   npm run sync --workspace @niceandjunky/bridgekit-example -- \
     bootstrap status --process hr-employees-learning
   ```

   Use `--bootstrap-run-id <id>` on later commands when an exact run must be
   selected. If the latest phase is `AWAITING_START`, proceed with Bootstrap
   Start; schedule enablement and `run-now` do not authorize its polling.

2. **Start the exact Bootstrap Run.** Bootstrap Start authorizes an existing
   worker to acquire both snapshots; it does not poll inline, resolve review,
   or activate a baseline. Run `bootstrap start` for the run and revision
   displayed by inspection; see its [command
   details](./cli-commands.md#bootstrap-start).

3. **Wait for worker polling.** Workers poll every
   `PROCESSING_INTERVAL_SECONDS`; the default is 10 seconds. Reuse the exact
   status command for the same run:

   ```bash
   npm run sync --workspace @niceandjunky/bridgekit-example -- \
     bootstrap status --process hr-employees-learning \
     --bootstrap-run-id 1a2b3c
   ```

   Wait at that configured interval until the phase is `AWAITING_REVIEW`,
   `AWAITING_ACTIVATION`, or `FAILED`. Re-running `bootstrap start` is not a
   polling or recovery operation.

4. **Inspect the proposal and refresh if needed.** Read the selected run's
   current cases:

   ```bash
   npm run sync --workspace @niceandjunky/bridgekit-example -- \
     bootstrap cases --process hr-employees-learning \
     --bootstrap-run-id 1a2b3c
   ```

   Inspect the explicit Source-to-Destination pairing summary for every
   mapping conflict. Do not infer a pairing or role from candidate IDs, case
   IDs, or a shared case group. If one side of the evidence is no longer
   suitable, use `bootstrap refresh --source` or `--target`, then repeat status
   and case inspection because changed evidence can invalidate decisions.

5. **Resolve every review case.** Use the snapshot IDs from the same current
   inspection:

   - `bootstrap approve-all` accepts every current, definite proposal without
     an operator decision and reports ambiguous and previously decided groups
     as skips;
   - `bootstrap approve` approves one exact Source-to-Destination pairing;
   - `bootstrap reject` rejects one exact unselected pairing. For a
     multi-candidate case, reject every unselected candidate;
   - `bootstrap classify --classification UNMANAGED` explicitly classifies an
     eligible Destination-only record.

   An OPEN Destination-only `UNMANAGED` outcome is proposed, not resolved.
   `bootstrap approve-all` or `bootstrap classify` can resolve a definite
   Destination-only proposal. Every review command records a reviewer and
   reason. Approval, rejection, classification, and bulk acceptance resolve
   review but do not activate Bootstrap or create Actions. Ambiguous and
   previously decided proposal groups remain unchanged; use individual review
   commands for unresolved cases.

6. **Verify the reviewed snapshot pair.** Re-run the exact status and cases
   commands from steps 3 and 4. Continue only when the run is
   `AWAITING_ACTIVATION` and reports no unresolved review cases.

7. **Apply Bootstrap Activation.** Activate the fully reviewed snapshot pair
   with `bootstrap apply --confirm`. See the [apply command
   details](./cli-commands.md#bootstrap-apply) for the exact evidence and
   accountability options. Successful `apply` performs Bootstrap Activation
   only: the approved
   identities, mappings, desired state, activation Trigger and Actions, and
   restored schedule state were durably recorded. It does not prove external
   Action Delivery completed.

8. **Observe Action Delivery completion.** Reuse the exact status command
   from step 3. Wait at `PROCESSING_INTERVAL_SECONDS`, 10 seconds by default,
   while delivery is `PENDING` or `PROCESSING`; the normal delivery worker
   owns retries. Observe the aggregate `deliveryStatus` until it reaches the
   terminal `SUCCESS` or `FAILED` outcome, and inspect the per-status Action
   counts for the delivered or failed Actions. Do not treat the successful
   activation result as a delivery result, and do not edit or replay TAR state.

### Sync Bootstrap lifecycle contract

Bootstrap Start is an Engine-owned lifecycle transition: it commits only the
selected `AWAITING_START` run to `BOOTSTRAPPING`, leaving polling, retries, and
recovery to an isolated worker. Refresh remains limited to the current run and
invalidates affected review decisions when its evidence changes. Programmatic
and CLI callers enter through `SyncBootstrapOperatorService.execute`; the
public command boundary validates payloads, resolves the selected run and
revision, applies semantic resource policy, and returns tagged outcomes with
consistent post-command status and case evidence. It dispatches one resolved
operator command to the Sync Persistence Module; callers do not reassemble
inspection, mutation, contribution, and cleanup. The persistence module still
rechecks current-run, phase, revision, and evidence invariants inside the
transaction. Individual approve, reject, and classify decisions share the
`REVIEW` intent, while bulk proposal acceptance remains `APPROVE_ALL`.

Bootstrap Activation is one Engine-owned transaction. It fails closed for
unresolved review, stale or over-age evidence, stale revision, wrong phase, or
historical-run selection. Its success requires the approved aggregate, durable
TAR Trigger and Actions, delivery summary, evidence IDs, and restored schedule
state; it still does not report completed external Action Delivery. The
[CLI reference](./cli-commands.md#bootstrap-commands) owns exact command
options and outcome presentation.

## Worker lifecycle

Bootstrap schedules:

- `processing-worker` every `PROCESSING_INTERVAL_SECONDS`;
- `action-delivery-worker` every `PROCESSING_INTERVAL_SECONDS`;
- `cleanup-worker` every `CLEANUP_INTERVAL_SECONDS`.
- `sync-schedule-worker` every `PROCESSING_INTERVAL_SECONDS` when schedule
  declarations are supplied at startup.

Core shipping and delivery replay have no Current worker. The concrete `hr-employees-learning` process is Current: after bootstrap
activation it polls
HR daily at `01:00` in the explicitly configured `UTC` IANA zone, reconciles
against retained Learning candidates, and persists TAR Actions plus review
outcomes without routine Learning polling. This is one Client Project
contribution; the generic lifecycle is described by the
[Poll & Sync guide](./polling-and-sync.md).

### Inspect worker-owned stages

Use IDs and state, not direct mutations, to follow a worker lifecycle. For a
claimed Sync occurrence, inspect its Poll Run and Reconciliation Run:

```sql
SELECT id, process_name, phase, lease_owner, lease_expires_at, attempts,
       completed_at, error_message
FROM sync_runs
ORDER BY created_at DESC
LIMIT 10;

SELECT id, system_id, entity_id, status, record_count,
       completed_at, error_message
FROM polling_runs
ORDER BY started_at DESC
LIMIT 10;

SELECT id, source_system_id, target_system_id, entity_id, status,
       matched_count, unmapped_count, pending_manual_review_count,
       completed_at, status_message
FROM reconciliation_runs
ORDER BY started_at DESC
LIMIT 10;
```

Follow Trigger Processing into the durable Action and Result:

```sql
SELECT id, source_system, event_type, status, processing_attempts,
       processing_error
FROM triggers
ORDER BY created_at DESC
LIMIT 10;

SELECT action.transaction_id, action.action_index, action.target_system,
       action.operation, action.status AS action_status,
       action.delivery_attempts, result.status AS result_status,
       result.message
FROM actions AS action
LEFT JOIN results AS result
  ON result.transaction_id = action.transaction_id
 AND result.action_index = action.action_index
ORDER BY action.updated_at DESC
LIMIT 10;
```

These examples only inspect progress. Lease renewal, Trigger Processing, Action
Delivery, retry, and Result changes remain worker-owned.

A normal sync treats only a complete HR snapshot as authoritative for Employee
absence. Employees missing from that snapshot with an active Learning mapping
produce `learning.deactivateEmployee` Actions. Source and target mappings stay
active through pending, retryable, ambiguous, or failed delivery; successful or
already-satisfied deactivation then archives both mappings and finalizes APP
soft deletion when no active role remains. Reappearance is keyed by the
HR-generated record ID and reactivates the prior canonical Employee identity.
Manager references use the HR-generated record ID. A manager created in the
same snapshot is delivered and mapped before a dependent Employee becomes
eligible; already mapped managers resolve to their Learning-generated record
ID. Null or blank HR manager references clear the Learning relationship, while
a non-empty reference missing from the snapshot creates review only for that
dependent Employee.

### Sync Schedule advancement

Schedule registration creates missing durable schedule state with its next
future IANA wall-clock boundary. Afterward, persisted recurrence, time zone,
enabled intent, and Bootstrap state are authoritative across restarts.
Registration never overwrites operator recurrence or enablement edits. A
revision-gated recurrence command recalculates `next_due_at` without changing an
active Sync Run.

The schedule worker performs one cohesive advancement call per definition.
That call atomically coalesces due slots, applies the Bootstrap gate, creates or
resumes at most one Trigger and Sync Run, and fences the owner lease. Polling,
heartbeat renewal, phase changes, `ACTIONS_READY`, and retry release are
private implementation steps of that operation rather than caller-composed
Persistence methods. Its typed outcome distinguishes idle, Bootstrap-gated,
downstream-active, retry-released, lease-lost, and actions-ready state.

Failures release the occurrence for retry, while expired leases resume the
same durable run. Enable, disable, and run-now operations never create a second
active occurrence. A schedule may declare
`bootstrapPolicy: none | required-once`;
omitted policy defaults to `none`. `required-once` blocks claims until a
successful Sync Bootstrap exists, while active Bootstrap Runs block claims
regardless of policy. Registration reconciles persisted policy idempotently and
preserves operator enablement intent across policy and Bootstrap transitions.
The Engine owns this generic policy contract and gate; a Client Project owns the
concrete Sync Process, policy selection, and entity-specific activation
contribution. The concrete HR Employee process declares `required-once` and
consumes its claim with an HR-only snapshot. Its aggregate reconciliation,
Sync Process, and absence-finalization operations enter through registered,
typed contributions; each returns semantic state and durable invariants verified
by the one Sync persistence module. Duplicate-safe reconciliation
reaches `ACTIONS_READY`; independent downstream processing and Action Delivery
complete the run as `COMPLETE`, `PARTIAL`, or `FAILED`.

### Trigger Processing

The worker claims pending or stale Triggers. For every Process Reaction selected from its injected registry, it runs `prepare`, then deterministic `transform`, and atomically writes the complete Action set. Matching reactions are ordered by target System and reaction name. No matching reaction is a successful zero-Action result.

- Action operation identifiers are registered strings. Operation contracts declare serializable Process and Driver JSON Schemas; unregistered or malformed Adapter output fails the Trigger terminally.
- A host contribution with Process Reactions supplies a
  `processReactionModule` reference through bootstrap. The Bree processing worker
  imports that module inside its isolated thread and validates its contribution
  before registering reactions.
- Retry cap: `TRIGGER_PROCESSING_MAX_ATTEMPTS`.
- Retry schedule: fixed `PROCESSING_INTERVAL_SECONDS`.
- Retryable: unavailable mapping database and unexpected internal failure.
- Terminal: malformed input, transformation errors, and explicit non-retryable `AppClient` errors.

Terminal or exhausted failures mark the Trigger `failed`.

### Action Delivery

The delivery worker claims durable Actions independently and owns each attempt and current Result.

- Each Action is resolved through an Action Delivery Driver registered for its destination System and configured Connection Type.
- Explicit prerequisite Action indexes are persisted separately from the
  deterministic target payload. A dependent Action is eligible only after every
  referenced Action succeeds; retryable, ambiguous, failed, or missing
  prerequisites remain ineligible.
- Host contributions declare the System, Connection Type, required runtime
  configuration fields, and a Driver factory. Bootstrap resolves the configured
  binding and constructs the registry; isolated delivery workers reconstruct it
  from the host contribution module and generic System Connection records.
  Database factories receive the health-checked session for that System.
- Isolated Action Delivery worker data explicitly carries validated System
  Connections, Driver contribution modules, operation contracts, retry policy,
  and Mock Outbound Mode. Missing or malformed Driver contribution data fails
  before an Action is claimed.
- Learning API and database Driver factories are Client Project registrations;
  their credentials and connection strings are carried only as generic System
  Connections. Database Drivers receive the normalized Database Session from
  Engine composition and do not receive raw vendor connection objects.
- The same registered operation contract validates the durable Driver input before transport dispatch, including inside isolated workers. Unregistered operations and invalid driver payloads produce terminal contract Results.
- Drivers return transport-neutral success, retryable failure, or terminal failure outcomes; HTTP details remain optional transport metadata.
- Unconfigured System Connections and unsupported driver capabilities produce explicit terminal Results.
- Successful target responses complete the Action.
- Successful or already-satisfied Learning deactivation records delivered
  absence, archives the Employee's HR and Learning mappings, and soft-deletes
  the Employee only when remaining mapping and manager-role checks allow it.
- Successful Learning creation captures the target-generated external ID, and
  successful create or update persists its Delivered Projection only after the
  destination succeeds. A failed or pending delivery retains the prior Delivered
  Projection.
- The Learning API driver treats HTTP 4xx responses as terminal and HTTP 5xx or ambiguous network outcomes as retryable.
- The Learning database driver requires an existing `employees` table with the
  canonical camelCase employee columns; the Client Project owns dialect-specific
  identifier quoting and generated-ID lookup. Bridgekit does not create or
  migrate external System schemas.
- The Learning database driver treats retryable normalized Database Adapter
  failures as retryable, while missing schema or columns, constraints, invalid
  payloads, and missing update targets are terminal.
- Ambiguous delivery reuses the Action's stable idempotency key.
- The Learning database drivers accept the stable Action key but do not enforce
  an external idempotency contract. If a prior commit was not recorded by
  Bridgekit, a retry can duplicate the write in an External System that does
  not enforce uniqueness.
- Retryable mapping persistence after a successful create retries only the mapping write.

The retry cap and counter are independent of Trigger Processing. Attempt caps
include the initial attempt; a value of `3` permits at most two retries.

## Offline outbound mode

After an Action is durable, `MOCK_OUTBOUND=true` skips external HTTP and
database interaction and records a simulated successful Result. External
database configuration and Driver contributions are still validated, but
Engine startup and isolated workers do not construct a Database Adapter or
open a socket. Scheduled external polling is not admitted in this mode; Action
Delivery still follows the durable Action and simulated Result path. Mock mode
does not bypass validation, Action construction, mapping behavior, or APP
persistence.

## Cleanup

Cleanup deletes expired Results, delivery-attempt rows, Actions, and Triggers in
one transaction according to `RETENTION_DAYS`. Polling Runs and their Sync Logs
use the independent `SYNC_LOG_RETENTION_DAYS` policy. Poll & Sync cleanup
preserves the latest complete baseline per System/entity, snapshots referenced by
pending Actions or unresolved review, and bootstrap candidate evidence that can
still participate in matching.

## Shutdown and failures

On `SIGINT` or `SIGTERM`, Bridgekit closes Fastify, stops Bree, closes
external System Database Sessions, and closes the APP Database. Failed
bootstrap cleanup also closes every external session opened by that attempt.
Worker failures are isolated from the HTTP process; startup and cleanup
failures are surfaced explicitly.

## Run

```bash
npm run build
npm start
curl http://localhost:3000/health
```

## Deployment

**Current:** run Bridgekit as a long-lived Node.js 22.18.0+ process. New Client
Projects should use the public initializer; the
[installation guide](./installation.md) owns Linux prerequisites and
copy-ready systemd, ingress, upgrade, and APP Database backup guidance:

1. Install production dependencies.
2. Provide the validated environment and system connection configuration.
3. Run `npm run build`.
4. Start the compiled process with `npm start`.
5. Persist and back up the configured APP Database location.
6. Terminate or proxy inbound transport according to the hosting environment; Bridgekit itself provides the Fastify HTTP listener.

Pending database migrations run during each startup. Keep the selected APP
Database continuously available across process replacements. For SQLite this
means retaining the database file; for remote APP Databases it means retaining
the configured server and schema. See the
[installation guide](./installation.md#app-database-operations-and-backups)
before changing targets.

Operators select combined, HTTP-only, or worker-only Engine runtime roles for
separate deployment processes. This changes process topology, not package
ownership; `FastifyBreeRuntimeHost` remains the standard Engine adapter.

## Debugging

- Check `GET /health` for Fastify and APP Database state plus registered
  schedules, active phases and leases, snapshot counts, Action aggregates, and
  the oldest unresolved review case. The response contains IDs and counts, not
  raw Employee payloads.
- Read startup validation errors before investigating downstream worker behavior.
- Inspect workers' process output for Trigger Processing, Action Delivery, and Cleanup failures.
- Use `sync schedule inspect` to distinguish enabled intent, due state, active
  Sync Run, and Bootstrap gating, including an `AWAITING_START` command.
- Use `sync bootstrap status` and `sync bootstrap cases` to inspect current
  review evidence before a state-changing Bootstrap command.
- Use `sync bootstrap start` to commit the waiting gate before a worker polls;
  this command never performs polling inline.
- Use [the read-only query guide](./database-queries.md) for Trigger, Action,
  Result, Poll Run, Sync Run, and review diagnostics. Do not use SQL to repair
  or advance state.
- Use [the complete CLI reference](./cli-commands.md) to verify exact options,
  confirmation rules, JSON shape, and exit behavior.
- Use the [webhook troubleshooting section](./webhooks.md#troubleshooting) for request, HMAC, Trigger, and Action symptoms.
