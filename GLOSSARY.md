# Bridgekit Glossary

> **Audience:** Contributors and agents who need the canonical Bridgekit vocabulary.
>
> This glossary owns domain definitions and avoided terminology. Runtime contracts, code shapes, schemas, and operations belong in the [technical documentation](./docs/technical/runtime.md); decisions belong in the [ADR index](./docs/adr/README.md).

## Core Concepts

### Trigger

An immutable record of one event received from a source system. Its raw source payload enters Trigger Processing, which may produce zero or more Actions.

### Action

A durable, destination-specific work unit produced by an Adapter from one Trigger. Each Action owns its delivery state, delivery attempts, and retry policy independently of the Trigger and other Actions.

### Adapter

A domain translation that prepares required identity references and deterministically converts one Trigger into a destination Action. Adapters do not own delivery, retry orchestration, or TAR persistence.

### TAR (Trigger-Action-Result)

The audit model for one integration:

1. **Trigger** records the immutable source event.
2. **Action** records each durable destination operation.
3. **Result** records each Action's current delivery outcome and retry state.

The APP Database is the authoritative TAR store. One Trigger can have zero or more Actions, and each Action owns its Result and attempt history.

### Registry

The canonical map used to discover Adapters. Registry keys combine source system, event type, and destination system.

### Source System

An external business system that supplies events to Bridgekit.

**Current:** `hr`, implemented by the vendor Zellis.

**Planned:** `recruitment`, `crm`, and `booking`.

### Destination System / Target System

An external business system that receives an Action.

**Current:** `learning`, implemented by the vendor Cornerstone On Demand.

### Event Type

The category of a source event that helps select a registered Adapter.

**Current HR events:** `new-employee-joins` and `employee-updated`.

### Source ID

The source system's unique identifier for an event. Bridgekit uses the source system and Source ID together for deduplication; the same ID from a different source system is a different event.

### Vendor Mapping

Documentation that maps a generic Bridgekit domain name to the external vendor implementing it. Integrations use generic domains so a vendor replacement does not rename the domain concept.

## Resilience and Operations

### APP Database

The authoritative Bridgekit store for Triggers, Actions, Results, mappings, retry metadata, and operational history.

**Current:** SQLite.

**Planned:** Other engines only after Bridgekit implements and verifies their driver, migration, configuration, connectivity, and operations contract.

_Avoid:_ local fallback, buffer, Core replica, shipping store.

### Trigger Processing

The stage that validates a persisted Trigger, resolves every matching Adapter, and durably records its complete Action set.

A Trigger with no matching Adapter completes with zero Actions. A Trigger Processing failure is owned by this stage and never exposes a partial Action set.

### Action Delivery

The stage that attempts one durable Action against its destination and records its Result. Delivery attempts are independent of Trigger Processing and other Actions.

_Avoid:_ shipping, dispatch, or processing when referring to this stage.

### Retry Attempt

One complete pass through either Trigger Processing or Action Delivery. The stages have separate counters, limits, and failure ownership.

### Ambiguous Delivery

An Action Delivery outcome where the destination may have committed the operation even though Bridgekit did not receive a conclusive response. A safe retry requires a stable idempotency key.

### Idempotency Key

A stable identifier that allows an operation to be repeated without creating duplicate effects.

_Avoid:_ logging token, Core key.

### Mock Outbound Mode

A **Current** test and local-development mode that replaces external target calls with a simulated successful response after the Action is durable. It does not bypass validation, transformation, or persistence.

### Bree Worker

An isolated Node.js worker used for Trigger Processing, Action Delivery, and maintenance work. Worker failure must not crash the HTTP process.

### Data Retention and Cleanup

The rule governing how long authoritative Trigger history remains available. Cleanup removes an expired Trigger's dependent operational records in one consistent maintenance operation.

## Identity Concepts

### System Mapping / Mapping

A durable association between an APP-owned canonical identity and that entity's identifier in one external system.

### APP Identity Store

The APP Database's identity-mapping role used by Adapters to resolve a canonical entity across external systems. Broader polling and reconciliation capabilities are **Planned**.

### Primary Entity

The entity that a current Adapter creates or updates in the destination system.

### Referenced Entity

An entity that the primary entity depends on, such as a manager. A referenced identity must already be mapped when the Adapter needs it.

### AppClient

The identity-ledger boundary used during Adapter preparation and mapping persistence. Its failures distinguish a missing mapping, an unavailable database, and a constraint violation.

## Planned Reconciliation Concepts

### Sync Log

**Status: Planned.** A durable snapshot record of an external system record fetched for comparison and reconciliation.

### Polling Worker

**Status: Planned.** A worker that fetches external-system records and appends Sync Log entries.

### Reconciliation Worker

**Status: Planned.** A worker that compares external snapshots, proposes identity matches, and maintains canonical mappings.

### Reconciliation State

The domain state of an identity candidate:

- `UNMAPPED`: no target candidate was found.
- `PENDING_MANUAL_REVIEW`: one or more partial or ambiguous candidates require review.
- `MAPPED`: one high-confidence association is usable by Adapters.
- `ARCHIVED`: the identity or candidate is no longer active but remains auditable.

### Matching Rules

The domain policy describing which identity fields establish a full match, a partial match, or no match.

### Sync Policy

The per-system-pair policy describing which entities must be represented across source and target systems.

These reconciliation terms describe a Planned capability; current code must not present them as implemented until verified.

## Naming Conventions

- Adapter names use source, event type, and target system, for example `hr-new-employee-joins-to-learning`.
- Prefer generic domain names (`hr`, `learning`) over vendor names (`zellis`, `cornerstone`) in domain code and discussion.
- Use **Current** for implemented and verified behavior.
- Use **Planned** beside behavior that is intended but not implemented.

## Canonical Sources

- [Business outcomes](./docs/business/overview.md)
- [Technical runtime](./docs/technical/runtime.md)
- [Webhook contract](./docs/technical/webhooks.md)
- [Technical architecture](./docs/technical/architecture.md)
- [Agent domain navigation](./docs/agents/domain.md)
- [Active and archived decisions](./docs/adr/README.md)

## Versioning

Last updated: 2026-11-25
