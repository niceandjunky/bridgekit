# Bridgekit Architecture

> **Audience:** Engineers and maintainers reviewing system topology and ownership boundaries.
>
> This document owns the component map. Detailed contracts link to the document that owns them.

## Ownership areas

Bridgekit is organized as a reusable engine plus host-owned integrations. The
Engine Configuration, public contribution contracts, and the production runtime
are published as the `@niceandjunky/bridgekit-engine` workspace package.
Generic transport capabilities are published as
`@niceandjunky/bridgekit-baseline`. The private
`@niceandjunky/bridgekit-example` workspace owns the current Client
composition, while the root Bridgekit package exposes the compatibility CLI
and lifecycle facade. Dependency direction is enforced across all workspaces.

The complete, file-by-file classification is the
[Engine ownership inventory](./engine-ownership-inventory.md). It records the
completed runtime extraction, publication policy, and any remaining repository
work separately from rejected ownership alternatives.

| Area | Owns | Must not own |
| --- | --- | --- |
| Engine | Standard HTTP and worker hosting, HTTP durability, TAR persistence, Trigger Processing, Action Delivery, durable retries, scheduling, workers, cleanup, health, public contracts, and lifecycle | Concrete Systems, vendor details, project-specific business rules, or publicly exposed framework internals |
| Engine Baseline | Reusable API and SQLite transport primitives, including authentication, pagination, response and failure classification, and generic execution | Concrete System fields, vendor endpoints, external schemas, or product policy |
| Client Business | The Integration Definition, business semantics, Canonical Entity Definitions, System Entity Contracts, source events, target Process Reactions, APP repositories/migrations, and System synchronization policy | Worker scheduling, durable TAR orchestration, Fastify/Bree ownership, or generic transport mechanics |
| Vendor Driver | Vendor-specific wire formats, endpoints, authentication variations, source snapshots, response envelopes, and external transport behavior | Domain translation, matching policy, durable retries, or TAR persistence |

A System is a business domain such as HR or Learning. A vendor implementation
such as Zellis or Cornerstone satisfies the transport needs of a configured
System. The composition root binds them together; System modules and engine
modules do not select concrete vendors directly.

APP is a special platform-owned canonical model area, not another external
System. Canonical definitions may be organized below APP, while APP Database
operations and entity materialization remain separate from System business
rules and external drivers.

## Standard runtime boundary

The Engine package owns the standard process runtime. Fastify supplies
the Engine's HTTP host and Bree supplies its isolated background-work runtime;
both are direct Engine dependencies and private implementation details. Client
Projects do not install, configure, type against, or extend Fastify or Bree
directly.

The public lifecycle starts from validated Engine Configuration and
exposes Engine-owned construction, start, and stop operations rather than
Fastify server or Bree scheduler objects. Engine Configuration selects whether
one process runs `all`, `http`, or `workers`, allowing the same package to scale
across processes without creating separate transport-hosting packages. Combined
startup is atomic: failure to initialize a required component stops resources
already created by that attempt.

Engine-owned Fastify routes accept Bridgekit HTTP input and expose health.
Client application routes belong to another service. Engine-owned Bree tasks
execute Trigger Processing, Action Delivery, cleanup, and registered
schedules. Client Projects contribute declarative Processes, Drivers,
schedules, and migrations; they do not register raw jobs.

The repository is configured as an npm workspace and starts HTTP and workers
through the package-owned Engine lifecycle. Runtime policy selects `all`,
`http`, or `workers` while the same validated configuration remains in use. The
Engine, Baseline, and compatibility facade are coordinated package releases.
Engine and Baseline can be packed and consumed independently.

Fastify and Bree are private Engine dependencies. This is the accepted
hosting decision, not a Phase 2 question. Compatibility composition now lives
in the private HR/Learning Client Project. Registry publication is governed by
the [package release guide](./package-release.md); any future repository
boundary is independent of the completed package ownership split.

### Current source layout

```text
src/
  server.ts
apps/example/src/
  env.ts
  drivers/
    cornerstone/
    sqlite/
  systems/
    app/entities/
    app/migrations/
    hr/entities/
    hr/events/
    hr/sync/
    learning/entities/
    learning/processes/
    learning/sync/
packages/engine/src/
  contracts/
  persistence/
  sync/
  webhooks/
  workers/
  engine-bootstrap.ts
  engine-runtime.ts
packages/baseline/src/
  api/
  sqlite/
```

This layout contains only implemented capabilities. Empty placeholders are not
created for Planned work. The concrete `hr-employees-learning` HR polling,
bootstrap, reconciliation, and scheduled delivery lifecycle is Current. Generic
polling extensions, routine target polling, and a management surface remain
Planned.

## Runtime topology

```text
Source system
      |
      v
HTTP ingestion -> APP Database
                       |
                  Bree workers
                   /       \
                  v         v
       Trigger Processing     Cleanup
                  |
              durable Actions
                  |
                  v
           Action Delivery
                  |
       Action Delivery Driver
                  |
       System Connection (api/sqlite)
                  |
                  v
             Target system
```

## Component ownership

| Concern | Canonical owner |
| --- | --- |
| Routes, payloads, HMAC, deduplication, and HTTP responses | [Webhook contract](./webhooks.md) |
| Startup, configuration, APP Database operations, workers, retries, cleanup, and shutdown | [Runtime guide](./runtime.md) |
| Step-by-step implementation trace | [Webhook walkthrough](./webhooks-walkthrough.md) |
| Product scope and status | [Root README](../../README.md) |
| Domain vocabulary | [Glossary](../../GLOSSARY.md) |
| Architectural decisions | [ADR index](../adr/README.md) |

## Boundary principles

- The HTTP edge owns accepting and durably recording a Trigger; it does not own destination work.
- Trigger Processing owns construction of the complete durable Action set.
- Action Delivery owns one Action's external attempt and Result.
- The APP Database is the authoritative persistence boundary; application layers access it through persistence interfaces.
- Business capability remains separate from generic route acceptance.
- Engine modules depend on public System and Driver contribution contracts, not
  concrete HR, Learning, Zellis, or Cornerstone implementations.
- The Bridgekit host composition root supplies one declarative contribution for
  Systems, Processes, Drivers, repositories, migrations, and operation
  contracts. Requests and workers receive explicit registries rather than mutate
  global registries on import.
- Trigger Processing receives an injected Process Reaction registry. Reactions
  are contributed for a source Business Event and sorted by target System,
  then reaction name, to assign stable zero-based Action indexes.
- Callable host reactions use an explicit module reference at startup. The
  isolated processing worker imports that host-owned module and reconstructs
  the validated registry instead of transferring functions out of the
  composition root.
- System modules depend on public engine contracts, never worker, database-row,
  Fastify, or Bree implementation details.
- The engine owns retry execution and records each outbound attempt. Drivers
  return normalized outcomes and retry hints rather than silently retrying
  writes.
- One source Business Event may select multiple destination Process Reactions,
  each producing zero or more Actions through the existing TAR lifecycle.
- Webhook and scheduled polling inputs converge on the same validated System
  representation before canonical mapping. The generic Sync lifecycle is
  Current and Engine-owned under
  [ADR-0012](../adr/0012-engine-owned-sync-lifecycle.md). Concrete Polling
  Drivers, Poll Mappers, policies, and bootstrap behavior are Client Project
  contributions. The runtime behavior is described in the
  [Poll & Sync specification](./polling-and-sync.md), including two-sided
  bootstrap before the first real delivery.

The production import graph is checked by
`npm run architecture:check`. The check rejects direct and transitive
engine-to-host dependencies, System business-to-engine implementation
dependencies, and Driver-to-System business dependencies. Use the ownership
inventory to verify that every production module remains represented; use the
architecture check and package-export test to verify the current boundary.

The packed package boundary is additionally checked by
`npm run package:smoke`. It packs Engine and Baseline, installs only those
tarballs into a clean non-workspace consumer, resolves declarations and ESM
through package-root exports, and starts and stops an Engine under Mock Outbound
Mode. Engine and Baseline are bundled with tsup, so each tarball ships only the
package-root entry (plus the Engine's Bree worker entry bundles) instead of the
compiled implementation tree. `src/__tests__/package-boundaries.test.ts`
verifies the exact package allowlists: bundled runtime JavaScript, root
declarations, source maps, README, license, and notice assets are present,
while tests, fixtures, Client Project code, and package-private implementation
modules are absent. Pull-request package validation runs this proof on Node 22,
24, and 26 and performs no npm publication.

Release publication is a separate reviewed-release workflow. It validates and
packs all three public artifacts, publishes the scoped Engine first, waits for
registry availability, publishes the exact matching Baseline, proves a clean
registry install, and finally publishes the legacy compatibility facade.
`@niceandjunky/*` publication uses npm provenance and public access. The
private HR/Learning workspace is bundled only by the compatibility package and
is never published separately.

## Integration vocabulary

| Term | Responsibility |
| --- | --- |
| System Connection | One validated, optional runtime configuration for a named System |
| Connection Type | The selected transport or persistence mode, currently `api` or `sqlite` |
| Adapter | Deterministically translates a Trigger into a destination Action after required identity preparation |
| Action Delivery Driver | Performs one Action operation for a destination System and Connection Type |
| Polling Driver | Client Project contribution that reads an external-system snapshot for one registered Sync Process |
| Poll Mapper | Client Project contribution that converts a polled external record into the registered canonical polling model |

A System Connection does not perform domain transformation. An Adapter does not own HTTP or database delivery. The Action Delivery registry selects a driver by destination System and Connection Type.

Adapters are currently the implemented representation of destination Process
Reactions. Host Process modules implement the public prepare/transform contract
and return namespaced operation keys.

## Public extension seam

The Engine consumes a small declarative contribution from the host. New Client
Projects install `@niceandjunky/bridgekit-engine` for lifecycle and public
contracts and `@niceandjunky/bridgekit-baseline` for generic transport
primitives. Each package supports only its root export. The `bridgekit` and
`bridgekit/engine` entry points are legacy compatibility facade exports with a
documented removal window. Current HR/Learning composition conveniences remain
private to the compatibility host and are not new scoped-package API.

The contribution supplies:

- System definitions and System Entity Contracts;
- Canonical Entity Definitions and Mapping Transforms;
- source events and destination Process Reactions;
- vendor Driver factories and the System-to-vendor binding;
- extensible operation registration and payload validation;
- host-owned entity repositories and explicit migrations.

Synchronization persistence is exposed through one Engine-owned
`SyncPersistenceModule` seam. Client Projects submit explicit lifecycle
commands and use its focused read operations; they do not compose separate
polling, reconciliation, Bootstrap, desire-generation, or Sync Process
persistence contracts. Domain-specific aggregate work is registered with a
validated contribution name and typed command payload. Contributions return a
semantic state and durable invariant summary; command values never carry
callbacks. The SQLite adapter keeps primitive transaction sequencing private to
that module so atomicity and invariant enforcement remain Engine-owned.

Action Delivery Driver contributions bind one System and Connection Type, name
the required fields in that generic System Connection, and provide a factory.
Composition resolves these bindings before constructing a registry. Isolated
workers receive the connection record and host module reference rather than
vendor-specific configuration fields.

Durable Actions use a namespaced operation key and an opaque payload validated by
the registered Process and Driver contracts. The engine persists and retries the
operation without compatibility operation identifiers, host-specific operation
unions, or host materialization branches.

The public seam is intentionally narrower than the implementation. Database
rows, Fastify request internals and server objects, Bree jobs and scheduler
objects, concrete worker classes, and host-specific materialization details are
private to their owners. The Engine contract package exports only its package
root; a package dependency is therefore not a public extension contract.

Generic API behavior is built by composing reusable authentication, pagination,
response classification, rate-limit, and retry-hint capabilities. Vendor
drivers configure or override those capabilities. Authentication credentials
remain runtime configuration rather than System definitions.

## APP materialization and migrations

The host project owns reviewed, explicit migrations and repositories for
canonical APP entity tables. The engine owns generic TAR, mapping, retry, and
operational records.

Startup order is:

1. validate the host contribution and configuration;
2. run engine migrations;
3. run host entity migrations in declared dependency order;
4. validate registry-to-schema compatibility;
5. initialize configured connections and start workers.

Dynamic DDL, generic JSON-only entity storage, and automatic migration
generation remain outside this design.

## Direct-SQL policy

Direct SQL is allowed only at the authoritative APP persistence boundary (TAR, APP mappings, and APP-owned operations) and inside a system-specific SQLite driver. Adapters, route handlers, and generic delivery orchestration remain SQL-agnostic. External SQLite schemas are owned by their external System and are never created or migrated by Bridgekit.

## Decisions

- [ADR-0002](../adr/0002-sqlite-primary-logging-architecture.md): authoritative APP persistence.
- [ADR-0004](../adr/0004-webhook-handler-decomposition.md): webhook decomposition.
- [ADR-0006](../adr/0006-async-trigger-processing-and-adapter-preparation.md): asynchronous processing and retry ownership.
- [ADR-0007](../adr/0007-system-connections-and-delivery-drivers.md): System Connections, Action Delivery Drivers, and the Direct-SQL boundary.
- [ADR-0005](../adr/0005-pluggable-multi-system-architecture.md): distinct
  Planned multi-System identity and administration design.
- [ADR-0009](../adr/0009-engine-systems-and-drivers-ownership.md): engine, System,
  and Driver ownership plus host contribution and startup seams.

Current implementation detail belongs in the linked technical documents, not in this topology map.
