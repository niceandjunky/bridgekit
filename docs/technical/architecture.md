# Bridgekit Architecture

> **Audience:** Engineers designing or integrating a Client Project.
>
> This document owns the system topology, dependency direction, and generic
> end-to-end process. Protocol details, operations, and architectural rationale
> remain in their linked canonical documents.

## Architectural model

Bridgekit separates reusable integration mechanics from client-specific
meaning. The **Engine** owns the durable runtime lifecycle; the **Baseline**
provides reusable transport capabilities; a **Client Project** supplies the
Systems, data contracts, processes, drivers, and policies that make an
integration useful for one organisation.

Client Project implementers should use the generated
[extension guides](../client-project/common/docs/technical/README.md) for the
public project-owned recipe. This page remains the Engine and package topology
reference.

The Engine deliberately does not know a Client Project's domain, vendors,
entities, event names, schedules, matching policy, or operation names. Those
values enter through a validated contribution. The same Engine process can
therefore be composed with different integrations without changing reusable
package code.

## Package and repository split

```text
Client Project
  |-- @niceandjunky/bridgekit-engine
  `-- @niceandjunky/bridgekit-baseline
                   |
                   `-- @niceandjunky/bridgekit-engine

private repository runtime
  |-- private example Client Project
  |-- @niceandjunky/bridgekit-engine
  `-- @niceandjunky/bridgekit-baseline
```

| Area | Owns | Must not own |
| --- | --- | --- |
| `@niceandjunky/bridgekit-engine` | HTTP hosting, worker hosting, lifecycle, authoritative APP persistence, TAR processing, scheduling, Sync lifecycle, retries, cleanup, health, public contribution contracts | Client domains, concrete Systems, vendor protocols, client policy, or framework objects in its public API |
| `@niceandjunky/bridgekit-baseline` | Generic API execution and asynchronous SQLite, MySQL, MariaDB, and PostgreSQL sessions, authentication, pagination, TLS/pool lifecycle, and normalized transport outcomes | Client entities, external schemas or SQL, vendor endpoints, business transformations, or retry orchestration |
| Client Project | Integration Definition, Systems and contracts, canonical entities, Process Reactions, synchronization policy, APP entity repositories and migrations, operator presentation, and vendor binding | Engine lifecycle, raw worker jobs, TAR orchestration, generic retries, or private Engine persistence details |
| Vendor Driver | External wire formats, endpoint behavior, authentication variations, snapshots, response envelopes, and vendor-specific execution | Domain matching, Process transformation, durable retries, scheduling, or TAR persistence |

The published packages support only their package-root exports. The repository
root is a private composition for the local example runtime; it is not
published and is not an extension API.

## Database terminology and boundary

| Term | Meaning | Owner |
| --- | --- | --- |
| Connection Type | Validated selection of `sqlite`, `mysql`, `mariadb`, `postgres`, or (for external Action Delivery) `api` | Engine configuration contract |
| Database Dialect | Canonical SQL family after normalization: `sqlite`, `mysql`, `mariadb`, or `postgres` | Engine/Baseline shared contract |
| APP Persistence Contract | Dialect-neutral persistence facade, options, observability, and Database Session types | Engine |
| APP Persistence Composition | Sole internal owner of APP mode, Connection Type, and Database Dialect selection, Database Session acquisition and ownership, adapter construction, composition setup, and failure cleanup | Engine |
| APP Persistence Adapter | Dialect-specific validation and construction of APP persistence behavior; PostgreSQL and MySQL-family adapters do not acquire sessions | Engine |
| SQLite internals | SQLite schema state, migrations, synchronous persistence, Sync Persistence, and asynchronous Database Session bridge | SQLite APP Persistence Adapter |
| Baseline Database Session | Long-lived asynchronous execution with transactions, health, pooling/TLS, normalization, and close | Baseline |
| Action Delivery Driver | One Client-owned destination operation selected by System and Connection Type | Client Project |

`postgresql` is accepted configuration input for the `postgres` alias and is
not a distinct Dialect. Database Adapters execute SQL supplied by their caller;
they do not own APP schemas, external schemas, migrations, or business queries.
Engine APP persistence owns APP SQL. Client Project repositories and migrations
own Client-added APP schema SQL. Client Project System Drivers own external
System SQL.

APP callers supply the requested mode and Connection Type but do not select
their implementation policy or reproduce composition. Composition alone selects
the APP mode, Connection Type, and Database Dialect. It checks deterministic
preconditions before acquisition, then acquires a Database Session in this
order: supplied session, supplied session factory, or serializable session
module. A successfully opened persistence object owns that session and closes it
through its normal close path. If setup fails after acquisition, Composition
attempts cleanup and keeps the setup error primary if closing also fails,
retaining the cleanup failure as context where supported.

The Engine may share the same normalized Database Adapter contract for APP and
external databases, but their authority is different. The APP Database is the
sole authoritative Bridgekit history. An external database remains owned by its
System, and Bridgekit neither creates nor migrates its schema.

This repository also contains a private example Client Project. Its concrete
domain is intentionally isolated under `apps/example`; Engine and Baseline code
must not import it. The corresponding source layout is:

```text
packages/engine/   reusable runtime and public contracts
packages/baseline/ reusable transport primitives
apps/example/      private example Client Project
src/               private local runtime entry point
```

## Composition boundary

A Client Project creates validated Engine Configuration containing:

- runtime and APP Database policy;
- runtime System Connections;
- a serializable Integration Definition or explicit module references to it.

The Integration Definition contributes:

- System definitions, System Entity Contracts, and canonical entity
  definitions;
- Mapping Transforms and namespaced Action Operation contracts;
- Process Reactions for inbound observations;
- registered Sync processes and domain-specific persistence contributions;
- Action Delivery Driver bindings by System and Connection Type;
- APP entity repositories, materializers, and reviewed migrations.

Registries are explicit. Importing a Client Project module must not mutate a
global registry, and request or worker code must not discover concrete modules
by convention. Callable contributions that cross an isolated worker boundary
use explicit module references; workers import and validate the contribution
instead of receiving functions from another process.

The public seam is intentionally narrower than the implementation. Database
rows, Fastify request/server objects, Bree jobs/schedulers, concrete worker
classes, and private persistence sequencing are not Client Project extension
points.

## Generic process

Bridgekit treats every accepted observation as durable work. A source
observation enters through either the HTTP edge or a registered Sync process.
Both routes ultimately create a **Trigger**, then allow the registered Client
Project logic to produce zero or more destination-specific **Actions**. Each
Action later receives a **Result** after an external delivery attempt.

```text
                         validated Client Project contribution
                                      |
                 +--------------------+--------------------+
                 |                                         |
external observation                         registered Sync recurrence
        |                                                |
        v                                                v
HTTP validation and deduplication          durable Sync occurrence and poll
        |                                                |
        +--------------------+---------------------------+
                             |
                             v
                     immutable Trigger
                             |
                             v
                   Trigger Processing
                 (prepare, reconcile,
                  and transform)
                             |
                             v
              complete durable Action set
                             |
                             v
                    Action Delivery
                             |
                             v
               bound Delivery Driver
                             |
                             v
                  Destination System
                             |
                             v
                     durable Result
```

The stages have distinct completion boundaries:

1. **Acceptance.** HTTP input is validated, authenticated when configured, and
   deduplicated. The HTTP path persists a pending Trigger before acknowledging
   the request. A scheduled occurrence follows its Engine-owned claim rules
   and creates the same durable Trigger lineage.
2. **Trigger Processing.** A worker selects the registered reactions or Sync
   contributions, prepares any required identity evidence, and constructs the
   destination Action plan. The complete Action set is committed atomically; a
   failed aggregate is not partially exposed. A valid Trigger may produce zero
   Actions.
3. **Action Delivery.** A separate worker claims each eligible Action and
   resolves its registered Driver from the Destination System and Connection
   Type. A Driver returns a transport-neutral success or classified failure; it
   does not perform unrecorded retries.
4. **Result.** Every attempt and mapping effect is durable. Retryable,
   ambiguous, and terminal outcomes remain distinguishable. Trigger completion
   does not claim that later external delivery succeeded.

Mock Outbound Mode preserves the same process. The Engine durably records the
Action first, short-circuits the external call, and records a simulated `200
OK` Result.

### Trigger-Action-Result invariants

- A Trigger is recorded before its Actions.
- An Action is recorded before external delivery is attempted.
- Every delivery attempt produces an observable Result state.
- One Trigger may own zero or more independently retryable Actions.
- Each Action retains a stable idempotency key across retries.
- Processing and delivery use independent attempt limits and failure state.
- The Engine, not a Driver or Process, owns retry orchestration.

These boundaries make the local APP Database the authoritative record of
accepted work even when a destination is unavailable or the external outcome is
ambiguous. Exact HTTP and TAR contracts are defined in the
[webhook contract](./webhooks.md), [runtime guide](./runtime.md), and
[ADR-0001](../adr/0001-trigger-action-result-event-model.md).

## Synchronization process

Scheduled integration uses the same TAR and delivery path but adds generic
occurrence, evidence, and reconciliation controls.

1. The Engine cohesively advances one registered Sync recurrence and creates
   or resumes a durable Sync Run under a fenced owner lease.
2. A Client Project Polling Driver acquires raw Source System records; a Poll
   Mapper normalizes them into Engine Polling Records before the Engine
   publishes a complete snapshot. The Engine does not publish a partial
   snapshot.
3. Registered Client Project reconciliation contributions compare source
   evidence with persisted identity and delivered state.
4. The Engine persists the resulting Trigger and complete Action plan, then
   publishes an `ACTIONS_READY` handoff.
5. Action Delivery handles external work through the normal Driver and Result
   lifecycle.
6. Independent downstream processing records completion, partial completion,
   or failure; the schedule owner does not claim delivery completion.

The Engine owns the cohesive schedule advancement operation, private claim and
lease mechanics, recurrence revisions, persisted schedule intent, evidence
freshness, Bootstrap gates, transaction boundaries, TAR persistence, and the
`ACTIONS_READY` handoff. The Client Project owns which Systems and entity are
involved, how records are polled and matched, which state is desired, which
review cases are possible, and what approved activation effects mean.
The Driver may provide retry hints, but the Engine exclusively schedules
durable retries and stages checkpoints. These boundaries keep the Polling Page
and Normalized Polling Diagnostic transport-neutral while retaining one
Engine-owned durable lifecycle.

Bootstrap is a gated first-use form of this process. It compares Client
Project-provided snapshots and creates reviewable, revisioned evidence. The
Engine rejects stale or unresolved review state; Client Project contributions
define the domain effects of an approved activation. Acceptance of activation
is not proof that later Action Delivery has succeeded.

The authoritative lifecycle details are in
[Poll and Sync](./polling-and-sync.md) and
[ADR-0012](../adr/0012-engine-owned-sync-lifecycle.md).

## Runtime boundary

The Engine core owns runtime orchestration but depends on the
framework-neutral `EngineRuntimeHost` contract. The standard
`FastifyBreeRuntimeHost` adapter owns Fastify and Bree instantiation. A Client
Project constructs the adapter and injects it with validated configuration;
it still uses only `start()`, `stop()`, and the supported
configuration/contribution contracts.

```text
validated configuration
          |
          v
Engine construction
          |
          v
Runtime host contract
          |
          +-- HTTP role: generic route descriptors
          |
          +-- worker role: generic job descriptors
          |
          v
     atomic shutdown
```

Runtime role may be `all`, `http`, or `workers`. The same package and
configuration model support combined or split-process deployment. Combined
startup is atomic: if a selected component fails, resources initialized by that
attempt are closed. Client Projects may select or implement a runtime host, but
they do not attach raw HTTP routes to the standard Engine listener or register
raw Bree jobs through Integration Contributions.

Startup validates configuration and contributions, runs Engine migrations,
applies Client Project entity migrations in dependency order, checks
registry-to-schema compatibility, and only then initializes external
connections and workers. See the [runtime guide](./runtime.md) for configuration
and operational behavior.

## Persistence and identity boundary

The APP Database is authoritative for:

- TAR Triggers, Actions, Results, attempts, and retry state;
- System Mappings and their history;
- Sync occurrences, schedules, snapshots, review evidence, and revisions;
- operational and cleanup state.

A Client Project may persist its canonical entity projection through registered
repositories, materializers, and explicit migrations. The Engine owns generic
mapping and operational persistence. APP entity tables must be reviewed and
relationally explicit; the Engine does not generate arbitrary DDL or store all
canonical state in a generic JSON table.

Within Engine persistence, internal deep modules own lifecycle policy.
`engine-identity-state.ts` owns mapping replacement, archival, and
desired/delivered projection intent. Focused Sync transition modules own
schedule, occurrence, polling, reconciliation, Bootstrap review and activation,
evidence, revision, history classification, and retention semantics;
`engine-sync-lifecycle.ts` remains the thin registration and composition point
for that policy. `engine-retention.ts` owns cleanup eligibility and retention
cutoff policy. Their interfaces contain lifecycle values rather than database
rows, SQL, sessions, transaction callbacks, or vendor clients.

Dialect adapters remain responsible for the corresponding storage mechanics:
queries and mutations, normalization, timestamp expressions, transactions,
leases and locks, revisions, migrations, batching, and session behavior.
Shared semantic policy must cross the owning transition or registered
deep-module boundary instead of being reimplemented by an HTTP handler, worker,
Client Project, or Dialect adapter. Public `AppPersistence`,
`SyncPersistenceModule`, and synchronous SQLite compatibility remain
composition surfaces, not alternate policy owners.

External Systems retain authority over their own records. Bridgekit stores only
the canonical identity, persistent identity projection, relationships, and
mappings needed for transformation and reconciliation. External database
schemas are System-owned and are never migrated by Bridgekit's Engine.

The Engine dependency direction is:

```text
APP Persistence Contract
        ^
        |
Dialect APP Persistence Adapter
        ^
        |
APP Persistence Composition
        ^
        |
Engine production composition
```

Adapters never depend on Composition, and Composition remains independent of
adapter-specific callers. Consequently, production openers and SQLite adapter
internals can be tested without coupling the adapter to remote Composition.

Composition selects the adapter and owns cross-cutting opening and cleanup
policy; each adapter retains dialect-specific SQL, migrations, read-only
enforcement, session validation, and transaction behavior. The single Sync
Persistence Module remains one Engine-owned seam across these adapters.

Engine APP persistence, Client Project APP repositories and migrations, and
Client Project System Drivers own schema-specific SQL at their respective
boundaries. Baseline Database Sessions execute that supplied SQL through
normalized operations. Process Reactions, HTTP handlers, and generic delivery
orchestration remain SQL-agnostic.

## Extension and dependency rules

- Engine code depends on public contribution contracts, never concrete Client
  Project modules or values.
- Baseline depends on Engine contracts, not on a Client Project.
- Client Project business code imports public Engine and Baseline package roots,
  never Engine implementation modules.
- Vendor Drivers may compose Baseline transport primitives but must not depend
  on Client Project business-process modules.
- Process Reactions create validated domain Actions; Drivers only deliver those
  Actions.
- Drivers return normalized outcomes and retry hints; the Engine persists and
  schedules retries.
- Operations use namespaced keys and validated opaque payloads rather than
  host-specific Engine branches.
- Credentials and connection selection are runtime configuration, not System
  definitions.
- Client Project migrations and repositories are explicit startup
  contributions, not implicit framework behavior.

The production boundaries are verified by `npm run architecture:check` and
`npm run package:genericity`. Packed installation and package-root behavior are
verified by `npm run package:smoke` and the package boundary tests. Publication
order is described in the
[package release guide](./package-release.md).

## Concrete example: the HR/Learning Client Project

The private `@niceandjunky/bridgekit-example` workspace demonstrates the
generic architecture with HR as a Source System, Learning as a Destination
System, and Employee as a canonical entity. It contributes:

- HR and Learning System contracts and Person/Employee APP entities;
- HR `new-employee-joins` and `employee-updated` Process Reactions;
- the `hr-employees-learning` scheduled Sync process with required-once
  Bootstrap;
- Employee identity, reconciliation, absence, and activation policy;
- HR and Learning polling or delivery Drivers.

These names and policies are values owned by the example Client Project, not
Engine concepts. The composition root binds them to the generic Engine and
Baseline APIs for the private local runtime. See the
[example Client Project guide](../../apps/example/README.md) and
[Poll and Sync example](./polling-and-sync.md#concrete-example-employees-from-hr-to-learning).

## Canonical references

| Concern | Canonical source |
| --- | --- |
| HTTP routes, payloads, authentication, deduplication, and responses | [Webhook contract](./webhooks.md) |
| Startup, configuration, APP Database operations, workers, cleanup, and shutdown | [Runtime guide](./runtime.md) |
| Registered Sync and Bootstrap lifecycle | [Poll and Sync](./polling-and-sync.md) |
| Operator commands | [Sync CLI reference](./cli-commands.md) |
| Package installation and publication | [Package release guide](./package-release.md) |
| Terminology | [Glossary](../../GLOSSARY.md) |
| Architectural constraints and rationale | [ADR index](../adr/README.md) |
