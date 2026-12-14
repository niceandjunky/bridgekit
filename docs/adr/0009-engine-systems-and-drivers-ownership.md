# ADR-0009: Engine, Systems, and Drivers Ownership

> **Audience:** Maintainers restructuring Bridgekit for host-owned integrations
> and the Engine package.

**Status:** Accepted; Phase 1, Phase 2.2 public-contract extraction, Phase 2.3 runtime extraction, Phase 2.5 Client Project extraction, and Phase 2.7 coordinated package publication implemented
**Date:** 2026-11-28  
**Authors:** @niceandjunky, Copilot  
**Related:** ADR-0001, ADR-0005, ADR-0006, ADR-0007, ADR-0008

## Context

Before Phase 1, Bridgekit placed operational mechanics, HR-to-Learning business
rules, canonical entity contracts, and vendor delivery implementation in
adjacent source areas. Several engine paths knew concrete HR, Learning,
Employee, or target-operation details. Adding a System or vendor therefore
required editing engine-owned registries and types rather than only
contributing new modules.

Another project imports Bridgekit's Engine package and supplies its own Systems,
business processes, APP entity definitions, and vendor Drivers.

## Decision

### Ownership model

The source is organized conceptually around four ownership areas:

- `engine`: HTTP durability, TAR persistence, Trigger Processing, Action
  Delivery, durable retries, workers, cleanup, health, and public lifecycle
  and contribution contracts;
- `baseline`: reusable generic API and SQLite transport capabilities,
  including authentication, pagination, response classification, retry
  hints, and generic execution;
- `systems`: business semantics, Canonical Entity Definitions, System Entity
  Contracts, source events, target Process Reactions, and System-owned
  synchronization policy;
- `drivers`: vendor-specific wire formats, endpoints, authentication
  variations, pagination, response envelopes, and external transport behavior.

Operational mechanics never belong under a System or vendor Driver.
Vendor-specific logic never owns domain translation or matching rules.

A System is a generic business domain. A vendor is a concrete implementation
selected for that System by the composition root. APP is a special
Bridgekit-owned canonical namespace rather than an external peer System.

### Target layout

The implemented package direction is:

```text
packages/engine/src/
  contracts/
  persistence/
  sync/
  webhooks/
  workers/
packages/baseline/src/
  api/
  sqlite/
apps/example/src/
  env.ts
  drivers/
    cornerstone/
    sqlite/
  systems/
    app/entities/
    hr/entities/
    hr/events/
    hr/sync/
    learning/entities/
    learning/processes/
    learning/sync/
src/
  env.ts
  server.ts
```

The root `env.ts` and `server.ts` modules are private local composition entry
points for the example Client Project. Exact filenames may change. Directories
must not be created merely to reserve unimplemented Planned capabilities.

### Public contribution seam

The host composition root explicitly registers:

- System definitions and System Entity Contracts;
- Canonical Entity Definitions and Mapping Transforms;
- source Business Events and destination Process Reactions;
- vendor Driver factories and System-to-vendor bindings;
- operation identifiers and payload validation;
- host-owned canonical repositories and ordered entity migrations.

Contributions are declarative. Importing a module must not mutate a global
registry. Engine workers, request paths, and registries receive host
contributions through the public seam rather than importing known Systems or
vendors.

Engine database rows, Fastify internals, Bree jobs, worker classes, and concrete
host materializers are private implementation details.

### Standard runtime boundary

Fastify and Bree belong to the Engine's standard runtime adapter rather than
to a Client Project Integration Definition or a separate transport-hosting
package. They are direct Engine package dependencies, but the Engine core does
not import their types or instantiate them. `EngineRuntimeHost` receives generic
route descriptors, job descriptors, and start/stop lifecycle calls.
`FastifyBreeRuntimeHost` translates those descriptors and owns HTTP listening,
worker scheduling, and framework cleanup. Fastify server/request/reply objects,
Bree scheduler objects, and concrete workers remain outside the generic host
contract.

The Engine lifecycle is constructed from validated Engine Configuration and an
explicit runtime host, and it provides Engine-owned start and stop operations.
The standard composition root constructs `FastifyBreeRuntimeHost`; alternate
host implementations may satisfy the generic contract, but do not gain access
to Integration Contributions as raw HTTP or scheduler extension points.
Runtime configuration selects `all`, `http`, or `workers` roles so the same
package can run one combined process or separate HTTP and worker processes
without changing ownership. Combined startup is atomic: a failure in either
required component stops resources created by that startup attempt.

Client Projects contribute configuration and integrations and explicitly
compose the standard host at the application entrypoint. They do not install
Fastify or Bree separately, register raw scheduler jobs through contributions,
or attach unrelated HTTP routes/plugins to the Engine-owned listener. Alternate
hosts are now a supported composition seam, not an Integration Definition
extension mechanism; a separate hosting package is still unnecessary because
the standard adapter remains Engine-owned.

This ownership decision is accepted. The public lifecycle API, runtime role
selection, and physical extraction into the Engine workspace package are
implemented.

### Durable Actions and Drivers

A durable Action has an extensible, namespaced operation key and an opaque
payload. The registered Process and destination Driver validate the concrete
operation and payload. The engine persists and retries the operation without
owning a closed host-specific operation union.

The reusable API module is composed from authentication, pagination, response
classification, rate-limit, and retry-hint strategies. Vendor Drivers configure
or override these capabilities.

Drivers do not silently retry writes. They return transport-neutral outcomes
and retry hints; the engine records the attempt in TAR state before scheduling
another attempt. This preserves auditability and avoids an unrecorded duplicate
write inside one delivery attempt.

### APP entity materialization

The host owns explicit, reviewed migrations and repositories for APP entity
tables. The engine owns generic TAR, mapping, retry, and operational schema.

Startup runs:

1. contribution and configuration validation;
2. engine migrations;
3. host entity migrations in declared dependency order;
4. registry-to-schema validation;
5. connection initialization and worker startup.

Dynamic DDL, generic JSON-only entity storage, and automatic migration
generation are not permitted by this decision.

### Dependency enforcement

Automated checks enforce that:

- engine code imports public contribution contracts rather than concrete
  Systems or vendor Drivers;
- System business modules import public engine contracts rather than engine
  implementation details;
- vendor Drivers may compose reusable API or SQLite capabilities without
  depending on System business modules.

The Engine and Client Project remain in one repository but are separate
workspace packages. The Phase 1 dependency boundaries and migrations are
implemented, as are the Phase 2.3 physical runtime move, Phase 2.5 Client
Project and Vendor Driver move, and Phase 2.7 package publication. The future
repository boundary remains independent. The current component map and generic
process are maintained in the
[technical architecture](../technical/architecture.md).

`npm run architecture:check` enforces these rules over direct and transitive
production imports. The Bridgekit composition root contributes its System,
Driver, persistence, process, and operation modules through one public host
contribution module; workers reconstruct the registries from explicit module
references rather than compatibility defaults.

## Verified Phase 1 state

- The Engine is constructed from validated Engine Configuration and an
  injected runtime host through one public start/stop lifecycle.
- The Engine core is framework-neutral; the standard Fastify/Bree adapter owns
  framework dependencies, while runtime roles support combined, HTTP-only, and
  worker-only processes.
- Engine workers receive validated configuration and explicit Client Project
  contribution module references.
- Generic contracts, registry mechanics, and persistence interfaces are
  Engine-owned; reusable API and SQLite transport capabilities are
  Baseline-owned.
- Current HR/Learning modules provide Client Business contracts, policy,
  repositories, migrations, and process contributions without becoming Engine
  dependencies.
- Vendor Drivers compose the Engine Baseline and return transport-neutral
  outcomes.
- Architecture checks enforce direct and transitive import boundaries and the
  narrowed package export surface.
- A synthetic Client Project exercises the public Engine boundary without
  HR/Learning implementation dependencies.

Phase 1 did not claim npm publication or an external-client install
experience.

Phase 2.2 later extracts Engine Configuration and the public contribution
contracts into the `@niceandjunky/bridgekit-engine` workspace package. The
package supports clean packed consumers through its root export. Phase 2.3
later moves persistence, TAR processing, webhook hosting, workers, schedules,
cleanup, Fastify, and Bree into that package while keeping implementation
objects private. Phase 2.5 moves the existing HR/Learning Client Business and
Vendor Drivers into a private Client Project workspace and leaves the root
application as a private local example composition.

Phase 2.7 coordinates the `1.0.0` publication of Engine, Baseline, and the
Blank Starter initializer. A reviewed GitHub Release is the publication gate.
Publication uses npm provenance, public access for scoped packages, strict
Engine-before-Baseline dependency order, initializer publication after both
runtime packages, registry availability checks, and clean published-package
verification. Manual workflow dispatch is always a dry run. The HR/Learning
workspace and root application remain private. See the [package release
guide](../technical/package-release.md).

## Alternatives considered

### Keep the current shared directories and add configuration flags

Rejected because registrations still require engine changes and the future
package split would retain hidden dependencies on HR, Learning, Employee, and
vendor implementations.

### Put reusable transport helpers under each System

Rejected because authentication, pagination, retry classification, and
transport composition would be duplicated across domains.

### Move HTTP and worker hosting into separate packages

Rejected for the target product because the standard adapter can remain in the
Engine package while its framework-neutral contract still permits testing and
substitution. Separate hosting packages would make each Client Project
coordinate package versions without a required distribution benefit. Runtime
roles provide split-process deployment within one Engine package.

### Make Client Project Integrations own Fastify or Bree

Rejected because Integration Definitions must remain transport-neutral and
must not coordinate framework dependency versions, process startup, worker
isolation, or shutdown. Client Projects compose the Engine-owned standard
adapter at the application boundary, but framework objects remain inappropriate
public integration extension points.

### Make the engine own every canonical entity table

Rejected because the engine cannot know arbitrary host entities, while dynamic
schema generation weakens migration review and relational guarantees.

### Let Drivers perform their own retries

Rejected because retries would evade durable TAR attempt recording and can
duplicate externally committed writes.

### Use a large vendor base class

Rejected because one inheritance hierarchy is a poor fit for independent
vendor variations in authentication, pagination, response shape, and rate
limiting. Small composable capabilities provide localized overrides.

## Consequences

- Concrete HR, Learning, vendor, and Employee knowledge has been removed from
  engine-owned operation types, persistence interfaces, registries, and worker
  setup. Learning operations are namespaced.
- A composition-level integration test becomes the primary proof that a
  host-supplied System and Driver work without engine edits.
- Existing Trigger, Action, Result, System Connection, Adapter, and identity
  contracts must be preserved during reorganization.
- Host-owned migrations and repositories are part of the public extension
  interface, increasing explicit startup work while preserving schema review.
- The Engine-owned Sync lifecycle is Current under ADR-0012. Client Projects
  register concrete Polling Drivers, Poll Mappers, Sync Process Definitions,
  and domain reconciliation or activation contributions without owning the
  generic schedule, transaction, revision, TAR, or completion sequence.
- The Engine runtime is reusable from its published package, and Client
  Projects use the Engine and Baseline package roots. Any future repository
  split remains a separate decision.

## Verification

Verification:

- host-supplied contribution routing and driver delivery without concrete
  engine imports;
- custom operation and payload validation;
- current HR-to-Learning webhook, processing, delivery, and E2E behavior;
- explicit migration ordering and registry-to-schema validation;
- engine/System/Driver dependency rules;
- `MOCK_OUTBOUND=true` focused Vitest runs;
- `npm run architecture:check`;
- `npm run type-check`;
- `npm run lint`.

## Related decisions

- [ADR-0001](./0001-trigger-action-result-event-model.md): TAR lifecycle.
- [ADR-0005](./0005-pluggable-multi-system-architecture.md): Planned
  multi-System identity and administration.
- [ADR-0006](./0006-async-trigger-processing-and-adapter-preparation.md):
  asynchronous processing and retry ownership.
- [ADR-0007](./0007-system-connections-and-delivery-drivers.md): System
  Connections and Action Delivery Drivers.
- [ADR-0008](./0008-canonical-entity-contract-registry.md): canonical and
  System contract ownership.
- [ADR-0012](./0012-engine-owned-sync-lifecycle.md): Engine-owned Sync
  lifecycle and Client Project contribution boundary.
