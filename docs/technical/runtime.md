# Bridgekit Runtime

> **Audience:** Engineers and operators responsible for running, configuring, and debugging Bridgekit.
>
> This document owns startup, APP Database, worker lifecycle, configuration, and shutdown. The [webhook contract](./webhooks.md) owns the HTTP request and response surface.

## Startup

`npm start` runs the compiled server. Environment and system configuration are
validated before the APP Database is opened and migrated. APP Database
initialization failure stops startup.

For local development, `npm run dev` uses Node's watch mode and loads `.env`
when present with `--env-file-if-exists`. `npm start` reads the process
environment; production deployments should provide configuration through their
runtime environment.

Bootstrap validates the system registry, synchronization policies, System Connections, and host entity-persistence contribution. It runs engine migrations first, then applies host entity migrations in declared dependency order, and validates registry-to-schema compatibility before external connections or workers initialize. External HR and Learning connections are optional. Missing connections are valid at startup; Action Delivery fails explicitly until the destination System Connection and matching Action Delivery Driver are available.

**Current:** the Engine package exposes one construction/start/stop lifecycle:

```ts
const engine = createEngine(configuration);
await engine.start();
await engine.stop();
```

Engine Configuration policy selects a runtime role of `all`, `http`, or
`workers`; the default is `all`. The roles permit separate HTTP and worker
processes while retaining one package and one configuration model. Fastify
and Bree objects remain private to the Engine, and combined startup cleans up
all initialized resources if HTTP or worker startup fails.
See the [standard runtime boundary](./architecture.md#standard-runtime-boundary)
for the accepted ownership model.

Phase 2.3 physically moved the production Engine runtime into
`@niceandjunky/bridgekit-engine`. Phase 2.5 then moved the HR/Learning Client
Project and Vendor Drivers into the private
`@niceandjunky/bridgekit-example` workspace and generic transport
primitives into `@niceandjunky/bridgekit-baseline`. The production Engine
imports are host-neutral, and the package roots enforce the composition
boundary. The coordinated public release is described in the
[package release guide](./package-release.md). The current file-by-file
ownership record and any independent future repository work are in the
[Engine ownership inventory](./engine-ownership-inventory.md).

External Client Projects require Node.js 22.18.0 or newer and install the scoped
Engine and Baseline package roots. The legacy root `bridgekit` package is a
compatibility window, not the preferred extension interface. It retains the
current private HR/Learning composition while new Client Projects install the
public packages directly.

Fastify and Bree are owned by the Engine. Client Projects do not install them,
receive framework-owned runtime objects, attach unrelated HTTP routes, or
register raw Bree jobs. Alternate hosting remains rejected rather than
deferred.

`APP_CONNECTION_TYPE=sqlite` is mandatory. `api`, `postgres`, `mysql`, and `mariadb` are not supported for APP. Higher-level code uses `AppPersistence`; APP SQLite construction and migrations remain inside the database implementation.

## Configuration

Engine-owned composition accepts one explicit `EngineConfiguration` with runtime
policy, APP Database Configuration, external System Connections, and one
Integration Definition. `defineEngineConfiguration` validates the declaration
without consulting the process environment, global registries, or filesystem
discovery. Callback-bearing capabilities and sync processes are supplied through
explicit module references so the configuration remains serializable. Explicit
composition retains unavailable external destinations as runtime states rather
than rejecting the Integration Definition.

The compatibility CLI still maps environment variables at bootstrap. Start
from `.env.example` and supply:

| Variable | Current default | Ownership |
| --- | --- | --- |
| `APP_CONNECTION_TYPE` | Required | Must be `sqlite` |
| `APP_CONNECTION_STRING` | Required | APP SQLite database path |
| `<SYSTEM>_CONNECTION_TYPE` | none | Optional external `sqlite` or `api` selection |
| `<SYSTEM>_CONNECTION_STRING` | Branch-required | Existing SQLite file for `sqlite` connections |
| `<SYSTEM>_API_URL` | Branch-required | Base URL for `api` connections |
| `<SYSTEM>_API_TOKEN` | Branch-required | Bearer token for `api` connections |
| `NODE_ENV` | `development` | `development`, `production`, or `test` |
| `PORT` | `3000` | Fastify listener |
| `PROCESSING_INTERVAL_SECONDS` | `10` | Trigger Processing and Action Delivery schedule, in seconds |
| `TRIGGER_PROCESSING_MAX_ATTEMPTS` | `3` | Maximum total Trigger Processing attempts, including the initial attempt |
| `ACTION_DELIVERY_MAX_ATTEMPTS` | `3` | Maximum total Action Delivery attempts, including the initial attempt |
| `STUCK_THRESHOLD_SECONDS` | `300` | Validated but not consumed by a Current runtime check |
| `CLEANUP_INTERVAL_SECONDS` | `3600` | Cleanup schedule, in seconds |
| `RETENTION_DAYS` | `30` | APP history retention |
| `SYNC_LOG_RETENTION_DAYS` | `30` | Poll & Sync snapshot and Sync Log retention |
| `MOCK_OUTBOUND` | `false` | Simulated target delivery after Action persistence |

Webhook authentication variables and signature behavior are defined in the [webhook contract](./webhooks.md).

Relative SQLite paths resolve from the process working directory. Bootstrap never creates external SQLite files or migrates external schemas. Configuring the `sqlite` branch requires only `<SYSTEM>_CONNECTION_STRING`; configuring the `api` branch requires only `<SYSTEM>_API_URL` and `<SYSTEM>_API_TOKEN`.

The selected branch is exclusive. Variables for the other Connection Type must be unset or blank; startup rejects populated cross-branch variables. An incomplete selected branch also fails configuration validation before the APP Database opens.

## APP Database

The configured APP Database is authoritative for Triggers, Actions, Results, mappings, retry state, and operational history. Webhook ingestion writes a pending Trigger before returning `202`; Trigger Processing later atomically creates a complete Action set; Action Delivery records target outcomes independently.

The host-owned compatibility contribution materialises separate `Person` and `Employee` records with APP-owned UUIDs, lifecycle timestamps, and soft deletion. Only the registry-declared persistent Person projection and Employee relationships are stored; inherited Person fields are not copied into the Employee table. Client Project migrations have independent versions recorded in the entity schema version table, while legacy name-only records are upgraded in place. Startup rejects duplicate client migration versions, changed persisted versions, missing dependencies, and schema drift, and adopts the prior engine-owned migration 14 marker on upgraded databases. Startup fails when these tables drift from the registry or their required foreign keys are missing.

Entity repositories and materializers are registered alongside those reviewed migrations. Trigger Processing invokes the registered materializer and AppClient invokes the registered repositories; neither public seam embeds new host-specific SQL. APP remains the platform-owned canonical projection and cannot be registered as an external peer System.

System Mappings retain external identifiers separately from canonical UUIDs. A canonical identity and an external identity each have at most one active mapping per entity and System. Replacing either side archives the prior active mapping. Successful source polling archives active mappings for external records absent from the current snapshot; APP identity records remain until their active required mappings and roles have been removed.

The default development path is `.data/app.db`. Inspect it with `./scripts/query-buffer.sh`. Bridgekit does not contact, replicate to, or backfill an external Core service.

Back up the configured APP Database while Bridgekit is stopped:

```bash
cp .data/app.db .data/app.db.backup.$(date +%Y%m%d-%H%M%S)
```

Pending migrations run at startup. Migration 12 removed obsolete Core shipping metadata while preserving TAR, mapping, and retry records.

## Sync Bootstrap operator review

**Current:** the Engine owns the generic Sync Bootstrap lifecycle under
[ADR-0012](../adr/0012-engine-owned-sync-lifecycle.md). Sync Bootstrap is
completed through application services: inspect, refresh, review/classify, and
apply. A Client Project contributes the registered process and domain-specific
refresh or activation semantics. Operators must not perform these transitions
through direct Bootstrap status updates, hand-written SQL, or fabricated TAR
rows. The temporary operator CLI is a presentation adapter over those supported
services, not a permanent architectural boundary. A future UI must preserve
the same service contracts and safety checks.

Inspection and mutation share one revision-bearing Sync persistence state
owner. Operator services inspect authoritative state, then submit explicit
review, refresh, or activation intent with that revision and the exact Poll Run
evidence identities; stale operator work is rejected rather than reconciled by
the presentation layer.

Normal Sync Processes use the same Sync persistence module for Poll Run,
Reconciliation Run, desired projection, Action-desire linkage, Trigger
recording, phase, and completion intent. The module owns primitive
coordination, durable-state checks, and revisioned command results. Client
Project code retains concrete identity and mapping semantics and submits the
required lifecycle intent through explicit Sync commands or focused module
reads. It does not coordinate lifecycle primitives or hold separate polling,
reconciliation, Bootstrap, or Sync Process persistence ports.

### Select the run and snapshots

Use an explicit Bootstrap Run ID when the evidence to be reviewed is already
known. Otherwise, supported inspection selects the latest run for the concrete
Sync Process by start time and deterministic row order. A missing run is an
error; a future or historical identity must never be replaced with a fallback
run.

Inspect the selected run before making or applying any decision. Confirm the
Sync Process, source and target snapshot IDs, current review cases, and schedule
state. Inspection output contains identifiers and counts, not raw Employee
payloads. Explicit run selection resolves only that run; refresh and activation
still reject a historical or otherwise non-current run.

### Inspect

Inspection has two views:

1. Run status: lifecycle phase, process, Sync Run, source and target snapshot
   IDs, review counts, schedule state, and activation delivery status when
   available.
2. Current review cases: the reason, proposal kind, candidate identifiers,
   outcome, decision state, and snapshot status for cases belonging to the
   selected Bootstrap Run.

The latest reviewed snapshot pair is the evidence boundary for all following
operations. Do not make a decision or activate from identifiers copied from an
earlier status response.

### Refresh

Refresh repolls one side through the registered Sync Bootstrap Process while
retaining the opposite snapshot. It recalculates outcomes and review proposals
and reports the before/after snapshot and review summary without printing raw
records.

Only the latest active run in `AWAITING_REVIEW` or `AWAITING_ACTIVATION` can be
refreshed. Activated `SUCCESS`, failed, historical, and in-progress runs are
rejected. Existing decisions survive only where evidence and proposals are
unchanged. If refresh changes evidence, the affected stale pairing decisions
are removed from the current proposal and cannot count toward activation. A
refresh invalidates the operator's prior status view, so inspect the current
snapshot IDs and cases again before continuing.

### Review and classify

Every decision must include reviewer identity, a non-blank reason, the selected
Bootstrap Run, and the exact source and target snapshot IDs inspected by the
operator. The supported application operation rejects stale or non-current
runs, cases, candidate pairings, and snapshot versions instead of changing a
different record.

Approve or reject one exact source-to-target System Record ID pairing at a
time. Multi-candidate cases retain a decision for every candidate pairing: at
most one may be approved, and every unselected pairing must be rejected. A
target-only record may instead be classified as `UNMANAGED`; no source mapping
is approved for that record.

The run remains reviewable until every current required case is resolved with a
valid decision for the current snapshot pair. It then advances to
`AWAITING_ACTIVATION`. A later evidence-changing refresh returns the affected
run to `AWAITING_REVIEW` rather than silently permitting activation.

### Apply and verify

Apply is the activation operation. It requires the exact reviewed source and
target snapshot IDs, a reviewed run, a reviewer, a reason, a maximum snapshot
age, and explicit confirmation. It fails closed for unresolved cases, changed
snapshot IDs, an over-age snapshot, an inapplicable lifecycle phase, or a run
that is not the latest active Bootstrap Run.

The supported activation operation atomically delegates entity-specific
materialization to the Sync Bootstrap Process. That process establishes
canonical identities and mappings, desired state, the activation Trigger, and
approved Actions; Action Delivery still uses the normal durable worker
lifecycle. The operator must not substitute direct status updates or fabricate
Trigger, Action, Result, or mapping rows.

After activation, verify the returned and subsequently inspected result:

- the Bootstrap Run reached `SUCCESS`;
- the activated source and target snapshot IDs match the reviewed pair;
- the activation Trigger ID and Action count are present;
- Bootstrap delivery is `PENDING`, `SUCCESS`, or `FAILED` as reported by normal
  delivery processing;
- the sync schedule's enabled state and next due time reflect the activated
  process.

Continue to inspect the run until delivery reaches the expected outcome. An
activation result verifies durable materialization, not that every external
delivery has already succeeded. For command-specific examples, see the
[Bootstrap operator CLI](../../apps/example/README.md#bootstrap-operator-cli);
the complete workflow above remains canonical and independent of that
temporary presentation layer.

## Worker lifecycle

Bootstrap schedules:

- `processing-worker` every `PROCESSING_INTERVAL_SECONDS`;
- `action-delivery-worker` every `PROCESSING_INTERVAL_SECONDS`;
- `cleanup-worker` every `CLEANUP_INTERVAL_SECONDS`.
- `sync-schedule-worker` every `PROCESSING_INTERVAL_SECONDS` when schedule
  declarations are supplied at startup.

Core shipping and delivery replay have no Current worker. The concrete
`hr-employees-learning` process is Current: after bootstrap activation it polls
HR daily at `01:00` in the explicitly configured `UTC` IANA zone, reconciles
against retained Learning candidates, and persists TAR Actions plus review
outcomes without routine Learning polling. Other polling and reconciliation
capabilities remain Planned under the accepted
[Poll & Sync specification](./polling-and-sync.md).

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

### Sync Schedule claiming

Schedule registration creates a missing durable schedule state with its next
future IANA wall-clock boundary. The scheduling worker atomically coalesces due
slots and creates at most one scheduled Trigger and Sync Run per process and
occurrence. Claims use renewable owner leases: failures release the occurrence
for retry, and expired leases resume the same durable run. Enable, disable, and
run-now operations never create a second active occurrence. Schedule claims are
Current. A schedule may declare `bootstrapPolicy: none | required-once`;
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
completes a run as `COMPLETE` or `PARTIAL` according to planned Actions and
manual-review outcomes.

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
- Isolated Action Delivery worker data explicitly carries validated System
  Connections, Driver contribution modules, operation contracts, retry policy,
  and Mock Outbound Mode. Missing or malformed Driver contribution data fails
  before an Action is claimed.
- Learning API and SQLite Driver factories remain compatibility registrations;
  their credentials and paths are carried only as generic System Connections.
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
- The Learning SQLite driver requires an existing file and `employees` table with the canonical camelCase employee columns; Bridgekit does not create or migrate External System SQLite schemas.
- The Learning SQLite driver treats open, busy, and locked database failures as retryable, while missing schema or columns, constraints, invalid payloads, and missing update targets are terminal.
- Ambiguous delivery reuses the Action's stable idempotency key.
- The SQLite driver accepts the stable Action key but does not enforce an external idempotency contract. If a prior commit was not recorded by Bridgekit, a retry can duplicate the write in an External System that does not enforce uniqueness.
- Retryable mapping persistence after a successful create retries only the mapping write.

The retry cap and counter are independent of Trigger Processing. Attempt caps
include the initial attempt; a value of `3` permits at most two retries.

## Offline outbound mode

After an Action is durable, `MOCK_OUTBOUND=true` skips the external Learning call and records a simulated successful Result. It does not bypass validation, Action construction, mapping behavior, or persistence.

## Cleanup

Cleanup deletes expired Results, delivery-attempt rows, Actions, and Triggers in
one transaction according to `RETENTION_DAYS`. Polling Runs and their Sync Logs
use the independent `SYNC_LOG_RETENTION_DAYS` policy. Poll & Sync cleanup
preserves the latest complete baseline per System/entity, snapshots referenced by
pending Actions or unresolved review, and bootstrap candidate evidence that can
still participate in matching.

## Shutdown and failures

On `SIGINT` or `SIGTERM`, Bridgekit closes Fastify, stops Bree, and closes the APP Database. Worker failures are isolated from the HTTP process; startup and cleanup failures are surfaced explicitly.

## Run

```bash
npm run build
npm start
curl http://localhost:3000/health
```

## Deployment

**Current:** run Bridgekit as a long-lived Node.js 22.18.0+ process:

1. Install production dependencies.
2. Provide the validated environment and system connection configuration.
3. Run `npm run build`.
4. Start the compiled process with `npm start`.
5. Persist and back up the configured APP Database location.
6. Terminate or proxy inbound transport according to the hosting environment; Bridgekit itself provides the Fastify HTTP listener.

Pending database migrations run during each startup. Keep the APP Database file available across process replacements.

Operators select combined, HTTP-only, or worker-only Engine runtime roles for
separate deployment processes. This changes process topology, not package
ownership; Fastify and Bree remain Engine-owned dependencies.

## Debugging

- Check `GET /health` for Fastify and APP Database state plus registered
  schedules, active phases and leases, snapshot counts, Action aggregates, and
  the oldest unresolved review case. The response contains IDs and counts, not
  raw Employee payloads.
- Read startup validation errors before investigating downstream worker behavior.
- Inspect workers' process output for Trigger Processing, Action Delivery, and Cleanup failures.
- Check `GET /health` for registered schedules, active phases and leases,
  snapshot counts, Action aggregates, and the oldest unresolved review case.
  This surface contains IDs and counts, not raw Employee payloads.
- Use `./scripts/query-buffer.sh` to inspect the authoritative APP Database.
- Use the [webhook troubleshooting section](./webhooks.md#troubleshooting) for request, HMAC, Trigger, and Action symptoms.
