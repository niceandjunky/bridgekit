# Bridgekit Engine Ownership Inventory

> **Audience:** Maintainers verifying the Phase 1 Engine separation and planning
> the later physical package or repository split.

**Status:** Phase 2.2 public-contract extraction implemented. The production
import graph and public exports are host-neutral. Engine Configuration and
public contribution contracts live in the
`@niceandjunky/bridgekit-engine` workspace package. Runtime hosting and the
current HR/Learning Client Project remain in the root package and repository.

## Scope and ownership categories

The inventory covers the production TypeScript modules under `src/` and the
extracted public-contract modules under `packages/engine/src/`. It excludes
`*.test.ts`, end-to-end test files, and `src/__tests__/fixtures/`, which are test
support rather than production modules.

| Category | Ownership rule |
| --- | --- |
| Engine | Reusable lifecycle, composition contracts, persistence, TAR processing, delivery orchestration, scheduling, HTTP/worker hosting, and package entry points. |
| Engine Baseline | Reusable transport capabilities that vendor Drivers configure or compose. The baseline must not know HR, Learning, Employee, Zellis, or Cornerstone behavior. |
| Client Business | The current HR/Learning Integration Definition, APP entity materialization, business processes, identity and reconciliation policy, compatibility environment mapping, and composition. |
| Vendor Driver | Transport or source adapters coupled to an external vendor or external System representation. |

Assignments describe the module's Phase 2 destination, not only its present
directory. The Engine lifecycle and Fastify/Bree host now live below
`src/engine/`. `src/server.ts` is the Client Business compatibility composition
entry point and supplies environment parsing plus HR/Learning defaults.

## Engine public-contract package

- `packages/engine/src/index.ts`
- `packages/engine/src/engine-configuration.ts`
- `packages/engine/src/contracts/action-delivery-driver.ts`
- `packages/engine/src/contracts/action-operation.ts`
- `packages/engine/src/contracts/app-client.ts`
- `packages/engine/src/contracts/contract-factories.ts`
- `packages/engine/src/contracts/contract-registry.ts`
- `packages/engine/src/contracts/contract-schemas.ts`
- `packages/engine/src/contracts/contract-types.ts`
- `packages/engine/src/contracts/desire-generation.ts`
- `packages/engine/src/contracts/entity-persistence.ts`
- `packages/engine/src/contracts/host-contribution.ts`
- `packages/engine/src/contracts/polling-persistence.ts`
- `packages/engine/src/contracts/process-reaction.ts`
- `packages/engine/src/contracts/reconciliation-persistence.ts`
- `packages/engine/src/contracts/schema-helpers.ts`
- `packages/engine/src/contracts/sync-persistence.ts`
- `packages/engine/src/contracts/sync-schedule.ts`

The matching files below `src/engine/contracts/` and
`src/engine/engine-configuration.ts` are temporary compatibility re-export
shims for the root package.

## Engine

- `src/index.ts`
- `src/engine/index.ts`
- `src/engine/engine-bootstrap.ts`
- `src/engine/engine-configuration.ts`
- `src/engine/engine-runtime.ts`
- `src/engine/error-category.ts`
- `src/engine/contracts/action-delivery-driver.ts`
- `src/engine/contracts/action-dependency.ts`
- `src/engine/contracts/action-operation.ts`
- `src/engine/contracts/app-client.ts`
- `src/engine/contracts/contract-factories.ts`
- `src/engine/contracts/contract-registry.ts`
- `src/engine/contracts/contract-schemas.ts`
- `src/engine/contracts/contract-types.ts`
- `src/engine/contracts/desire-generation.ts`
- `src/engine/contracts/entity-persistence.ts`
- `src/engine/contracts/host-contribution.ts`
- `src/engine/contracts/polling-persistence.ts`
- `src/engine/contracts/process-reaction.ts`
- `src/engine/contracts/reconciliation-persistence.ts`
- `src/engine/contracts/schema-helpers.ts`
- `src/engine/contracts/sync-persistence.ts`
- `src/engine/contracts/sync-schedule.ts`
- `src/engine/persistence/database.ts`
- `src/engine/persistence/sqlite-tar-repository.ts`
- `src/engine/persistence/migrations/006_add_actions_status.ts`
- `src/engine/persistence/migrations/007_add_actions_updated_at.ts`
- `src/engine/persistence/migrations/008_add_pluggable_architecture_tables.ts`
- `src/engine/persistence/migrations/009_enforce_mapped_identity_uniqueness.ts`
- `src/engine/persistence/migrations/010_canonical_tar_action_results.ts`
- `src/engine/persistence/migrations/011_trigger_processing_claim.ts`
- `src/engine/persistence/migrations/012_remove_shipping_metadata.ts`
- `src/engine/persistence/migrations/013_separate_processing_and_delivery.ts`
- `src/engine/persistence/migrations/014_poll_and_sync.ts`
- `src/engine/persistence/migrations/015_sync_schedules.ts`
- `src/engine/persistence/migrations/016_sync_bootstrap.ts`
- `src/engine/persistence/migrations/017_sync_bootstrap_review.ts`
- `src/engine/persistence/migrations/019_sync_bootstrap_delivery.ts`
- `src/engine/persistence/migrations/020_action_dependencies.ts`
- `src/engine/persistence/migrations/021_sync_generations.ts`
- `src/engine/sync/schedule.ts`
- `src/engine/webhooks/action-delivery.ts`
- `src/engine/webhooks/app-client.ts`
- `src/engine/webhooks/deduplication-engine.ts`
- `src/engine/webhooks/deduplication.ts`
- `src/engine/webhooks/handler.ts`
- `src/engine/webhooks/health-check.ts`
- `src/engine/webhooks/hmac.ts`
- `src/engine/webhooks/payload-validator.ts`
- `src/engine/webhooks/request-orchestrator.ts`
- `src/engine/webhooks/schemas.ts`
- `src/engine/webhooks/tar-logger.ts`
- `src/engine/webhooks/trigger-processor.ts`
- `src/engine/workers/action-delivery-worker.ts`
- `src/engine/workers/cleanup-worker.ts`
- `src/engine/workers/processing-worker.ts`
- `src/engine/workers/sync-schedule-worker.ts`
- `src/engine/workers/worker-failure.ts`

## Engine Baseline

- `src/drivers/api/api-driver.ts`
- `src/drivers/api/authentication.ts`
- `src/drivers/api/http-status.ts`
- `src/drivers/api/pagination.ts`
- `src/drivers/sqlite/sqlite-driver.ts`

These modules are generic transport primitives. They may be moved with the
Engine package even though their present directory is named `drivers/`.

## Client Business

- `src/env.ts`
- `src/server.ts`
- `src/systems/bootstrap-process.ts`
- `src/systems/bootstrap.ts`
- `src/systems/contribution.ts`
- `src/systems/registry.ts`
- `src/systems/contracts/factories.ts`
- `src/systems/contracts/person-employee.registry.ts`
- `src/systems/app/client.ts`
- `src/systems/app/composition.ts`
- `src/systems/app/entity-persistence.ts`
- `src/systems/app/processes.ts`
- `src/systems/app/entities/employee.ts`
- `src/systems/app/entities/employee-reconciliation.ts`
- `src/systems/app/entities/person.ts`
- `src/systems/app/migrations/014_canonical_person_employee.ts`
- `src/systems/app/migrations/015_canonical_employee_id.ts`
- `src/systems/app/sync/bootstrap-review.ts`
- `src/systems/app/sync/employee-bootstrap.ts`
- `src/systems/app/sync/employee-snapshot.ts`
- `src/systems/hr/entities/employee.ts`
- `src/systems/hr/events/employee.ts`
- `src/systems/hr/sync/employee-polling.ts`
- `src/systems/learning/entities/employee.ts`
- `src/systems/learning/processes/hr-employee-identity.ts`
- `src/systems/learning/processes/hr-employee-sync.ts`
- `src/systems/learning/processes/hr-employee-updated.ts`
- `src/systems/learning/processes/hr-new-employee-joins.ts`

## Vendor Driver

- `src/drivers/cornerstone/action-delivery-drivers.ts`
- `src/drivers/cornerstone/learning-client.ts`
- `src/drivers/cornerstone/learning-employee-source.ts`
- `src/drivers/cornerstone/learning-operation.ts`
- `src/drivers/cornerstone/learning-sqlite-driver.ts`
- `src/drivers/sqlite/hr-employee-snapshot-source.ts`
- `src/drivers/sqlite/hr-employee-source.ts`
- `src/drivers/sqlite/learning-employee-snapshot-source.ts`

The three system-named SQLite sources live outside the current Cornerstone
directory but are still vendor-facing drivers: each assumes a concrete
external `employees` representation and therefore does not belong to the
Engine Baseline.

## Current HR/Learning Integration Definition

The current Client Project contributes one Integration Definition that binds:

- the `hr` and `learning` Systems;
- Canonical Person and Employee definitions plus HR and Learning System
  Entity Contracts and transforms;
- HR `new-employee-joins` and `employee-updated` webhook reactions;
- the `hr-employees-learning` scheduled process, bootstrap, reconciliation,
  employee absence, manager ordering, and create/update/deactivate behavior;
- APP-owned Person/Employee repositories, materializers, and reviewed
  migrations;
- Learning API and SQLite Action Delivery Driver bindings.

The Engine supplies durable scheduling, Trigger Processing, Action Delivery,
TAR persistence, retry behavior, and lifecycle ownership. The HR/Learning
modules supply the domain meaning of those contributed contracts. The detailed
runtime sequence remains owned by the
[runtime guide](./runtime.md), while the concrete polling and bootstrap rules
remain owned by the [Poll & Sync specification](./polling-and-sync.md).

### Current vendor behavior

- **Zellis HR:** HR webhook and SQLite snapshot adapters translate the
  vendor-facing input into the current HR Employee System Contract. The
  contract and runtime behavior remain owned by the
  [webhook contract](./webhooks.md) and [Poll & Sync
  specification](./polling-and-sync.md), not the Engine.
- **Cornerstone Learning:** vendor bindings compose the Engine's generic API or
  SQLite baseline with Learning-specific operations, external schema
  assumptions, authentication, and response handling. Exact delivery,
  idempotency, retry, and offline-outbound behavior remains owned by the
  [Action Delivery runtime contract](./runtime.md#action-delivery).

These summaries assign responsibility only; the linked technical documents and
Driver implementations remain the sources for concrete protocol and schema
details.

## Verification method

Reconcile the inventory with production files:

```bash
find src -type f -name '*.ts' \
  ! -name '*.test.ts' \
  ! -path '*/__tests__/*' -print \
  | sort
find packages/engine/src -type f -name '*.ts' \
  ! -name '*.test.ts' -print \
  | sort
```

Each path must appear in exactly one ownership category above. Then verify the
enforced boundaries and published surface:

```bash
MOCK_OUTBOUND=true npx vitest run src/engine/architecture-boundaries.test.ts
npm run type-check
npm run lint
```

The architecture test verifies production import resolution, direct and
transitive Engine isolation, public package exports, Client Business dependence
on public Engine contracts, and Driver independence from System business
modules. It intentionally checks architectural behavior rather than parsing
this document.

## Phase 2 handover

The remaining work is a packaging and extraction exercise, not a new runtime
ownership design.

| Phase 2 prerequisite | Required outcome |
| --- | --- |
| Split the root lifecycle module from its compatibility host | **Complete:** `createEngine` and the Engine-owned Fastify/Bree lifecycle load without importing `src/env.ts`, `src/systems/*`, or HR/Learning defaults. |
| Select the physical Engine public-contract boundary | **Complete:** Engine Configuration and public contribution/configuration contracts publish from the `@niceandjunky/bridgekit-engine` workspace package through its package root. Runtime and Engine Baseline extraction remain separate work. |
| Extract the Client Project composition | Move Client Business modules and its environment/CLI compatibility entry point without changing the public Engine contribution contract. |
| Extract vendor packages or a client-owned vendor area | Move Vendor Driver modules while retaining explicit Driver contributions and generic Engine Baseline dependencies. |
| Define package release and validation policy | Choose package names, versioning, release automation, dependency publication order, and an external-client install smoke test. |

The following are **not** unresolved Phase 2 prerequisites:

- alternate HTTP frameworks or worker schedulers: Fastify and Bree are the
  accepted private Engine runtime;
- Client Project ownership of raw Fastify routes or Bree jobs: rejected because
  lifecycle invariants remain Engine-owned;
- generic Poll & Sync extensions, routine target polling, or new business
  integrations: Product capabilities may be added independently of the
  ownership split;
- changing the current Trigger, Action, Result, retry, retention, or
  idempotency contracts: the split must preserve those verified semantics.

## Review checklist

- No production module is unclassified or classified more than once.
- `src/engine` has no concrete Client Business or Vendor Driver dependency.
- Client Business modules import Engine public contracts rather than Engine
  implementation details.
- Fastify and Bree are Engine-owned implementation dependencies and are not
  public extension objects.
- Root exports expose the lifecycle, public contracts, and generic Driver
  primitives only.
- Phase 2 documentation distinguishes the completed public-contract workspace
  from deferred registry publication, runtime extraction, and release policy.
