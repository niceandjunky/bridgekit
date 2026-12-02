# Bridgekit Engine Ownership Inventory

> **Audience:** Maintainers verifying Engine, Baseline, and Client Project
> ownership boundaries.

**Status:** Phase 2.7 coordinated `0.2.0` package publication implemented. The
production import graph and public exports are host-neutral. Engine Configuration and
public contribution contracts live in the
`@niceandjunky/bridgekit-engine` workspace package. Runtime hosting lives in
that package, generic transport primitives live in
`@niceandjunky/bridgekit-baseline`, and the private HR/Learning Client Project
lives in `@niceandjunky/bridgekit-hr-learning`. The root `bridgekit` package is
the legacy compatibility facade.

## Scope and ownership categories

The inventory covers production TypeScript modules under `src/`,
`apps/hr-learning/src/`, `packages/engine/src/`, and `packages/baseline/src/`.
It excludes tests and fixtures, which are support rather than production
modules.

| Category | Ownership rule |
| --- | --- |
| Engine | Reusable lifecycle, composition contracts, persistence, TAR processing, delivery orchestration, scheduling, HTTP/worker hosting, and package entry points. |
| Engine Baseline | Reusable transport capabilities that vendor Drivers configure or compose. The baseline must not know HR, Learning, Employee, Zellis, or Cornerstone behavior. |
| Client Business | The current HR/Learning Integration Definition, APP entity materialization, business processes, identity and reconciliation policy, compatibility environment mapping, and composition. |
| Vendor Driver | Transport or source adapters coupled to an external vendor or external System representation. |

`src/server.ts` and `src/env.ts` are compatibility facades. The Client
Project owns the environment mapping and HR/Learning composition behind those
facades.

## Engine

- `src/index.ts`
- `src/engine/index.ts`
- `src/engine/engine-configuration.ts`
- `src/engine/contracts/`
- `packages/engine/src/index.ts`
- `packages/engine/src/engine-configuration.ts`
- `packages/engine/src/engine-bootstrap.ts`
- `packages/engine/src/engine-runtime.ts`
- `packages/engine/src/error-category.ts`
- `packages/engine/src/contracts/`
- `packages/engine/src/persistence/`
- `packages/engine/src/sync/`
- `packages/engine/src/webhooks/`
- `packages/engine/src/worker-jobs.ts`
- `packages/engine/src/workers/`

## Engine Baseline

- `packages/baseline/src/index.ts`
- `packages/baseline/src/api/api-driver.ts`
- `packages/baseline/src/api/authentication.ts`
- `packages/baseline/src/api/http-status.ts`
- `packages/baseline/src/api/pagination.ts`
- `packages/baseline/src/sqlite/sqlite-driver.ts`

These modules are generic transport primitives. They are independent of
concrete business Systems and Vendors.

## Client Business

- `src/env.ts` (compatibility re-export)
- `src/server.ts` (compatibility CLI/lifecycle facade)
- `apps/hr-learning/src/index.ts`
- `apps/hr-learning/src/env.ts`
- `apps/hr-learning/src/systems/bootstrap-process.ts`
- `apps/hr-learning/src/systems/contribution.ts`
- `apps/hr-learning/src/systems/registry.ts`
- `apps/hr-learning/src/systems/contracts/person-employee.registry.ts`
- `apps/hr-learning/src/systems/app/entity-persistence.ts`
- `apps/hr-learning/src/systems/app/processes.ts`
- `apps/hr-learning/src/systems/app/entities/`
- `apps/hr-learning/src/systems/app/migrations/`
- `apps/hr-learning/src/systems/app/sync/`
- `apps/hr-learning/src/systems/hr/`
- `apps/hr-learning/src/systems/learning/`

## Vendor Driver

- `apps/hr-learning/src/drivers/cornerstone/action-delivery-drivers.ts`
- `apps/hr-learning/src/drivers/cornerstone/learning-client.ts`
- `apps/hr-learning/src/drivers/cornerstone/learning-employee-source.ts`
- `apps/hr-learning/src/drivers/cornerstone/learning-operation.ts`
- `apps/hr-learning/src/drivers/cornerstone/learning-sqlite-driver.ts`
- `apps/hr-learning/src/drivers/sqlite/hr-employee-snapshot-source.ts`
- `apps/hr-learning/src/drivers/sqlite/hr-employee-source.ts`
- `apps/hr-learning/src/drivers/sqlite/learning-employee-snapshot-source.ts`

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
find apps/hr-learning/src -type f -name '*.ts' \
  ! -name '*.test.ts' -print \
  | sort
find packages/engine/src -type f -name '*.ts' \
  ! -name '*.test.ts' -print \
  | sort
find packages/baseline/src -type f -name '*.ts' -print \
  | sort
```

Each path must appear in exactly one ownership category above. Then verify the
enforced boundaries and published surface:

```bash
MOCK_OUTBOUND=true npx vitest run src/engine/architecture-boundaries.test.ts
npm run type-check
npm run lint
npm run package:smoke
MOCK_OUTBOUND=true npx vitest run \
  src/__tests__/package-install.e2e.test.ts \
  src/__tests__/package-boundaries.test.ts
```

The architecture test verifies production import resolution, direct and
transitive Engine isolation, public package exports, Client Business dependence
on public Engine contracts, and Driver independence from System business
modules. The package smoke packs Engine and Baseline, installs both tarballs in a
clean non-workspace directory, type-checks a minimal external Client Project,
and starts and stops the Engine lifecycle. The package-boundary tests verify the
published file allowlist and package-root-only dependency direction. It
intentionally checks architectural behavior rather than parsing this document.

## Phase 2 handover

The runtime extraction and coordinated package publication are complete.
Any future host/vendor package or repository split is independent of the
implemented Phase 2 ownership design.

| Phase 2 prerequisite | Required outcome |
| --- | --- |
| Split the root lifecycle module from its compatibility host | **Complete:** `createEngine` and the Engine-owned Fastify/Bree lifecycle load without importing `src/env.ts`, `src/systems/*`, or HR/Learning defaults. |
| Select the physical Engine public-contract boundary | **Complete:** Engine Configuration, public contribution/configuration contracts, and the complete private runtime publish from the `@niceandjunky/bridgekit-engine` workspace package through its package root. |
| Extract the private Engine runtime | **Complete:** Persistence, migrations, TAR processing, HTTP hosting, workers, schedules, cleanup, Fastify, and Bree live in the Engine package; root startup delegates to `createEngine`. |
| Extract the Client Project composition | **Complete:** Client Business, APP ownership, environment composition, and Integration Definition live in the private `apps/hr-learning` workspace; root startup is a compatibility facade. |
| Extract vendor packages or a client-owned vendor area | **Complete:** Vendor Drivers live in the private Client Project and compose public Engine and Baseline package-root APIs. |
| Prove the packed external Client Project boundary | **Complete:** Node 20 and active-LTS PR validation pack both scoped packages, install their tarballs outside the workspace, validate ESM/declarations and lifecycle startup, and inspect publication contents without publishing to npm. |
| Define package release policy | **Complete:** `0.2.0` publishes Engine, verifies availability, publishes Baseline, verifies a clean install, and publishes the compatibility facade only from a reviewed GitHub Release. Scoped publication uses npm provenance and public access. |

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
- `packages/engine/src` has no concrete Client Business or Vendor Driver dependency.
- Client Business modules import Engine public contracts rather than Engine
  implementation details.
- Fastify and Bree are Engine-owned implementation dependencies and are not
  public extension objects.
- Root exports expose the lifecycle, public contracts, and generic Driver
  primitives only.
- Phase 2 documentation distinguishes completed package publication from any
  independent future repository split.
