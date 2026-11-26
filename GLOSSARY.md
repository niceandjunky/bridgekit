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

### System Connection

One validated runtime configuration for a named System. A connection records its selected Connection Type and only the credentials or database path required by that branch. External System Connections are optional; an unavailable destination produces an explicit Action Delivery failure.

### Connection Type

The selected capability boundary for a System Connection. Current external values are `api` and `sqlite`; the APP System supports only `sqlite`.

### Action Delivery Driver

A transport-specific implementation that executes one destination Action for a System and Connection Type. Current Learning drivers support API and system-specific SQLite delivery. Drivers return transport-neutral outcomes; they do not construct Actions or own retry orchestration.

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

_Avoid:_ local fallback, buffer, Core replica, shipping store.

APP persistence access and system-specific SQLite driver access are the allowed direct-SQL boundaries. Higher-level Adapters, route handlers, and generic delivery orchestration use persistence or driver interfaces. Driver support and database operations are owned by the [runtime guide](./docs/technical/runtime.md).

### Trigger Processing

The stage that owns construction of the complete Action set for one persisted Trigger. Its contract and failure policy are owned by the [runtime guide](./docs/technical/runtime.md#trigger-processing).

### Action Delivery

The stage that owns one durable Action's delivery. Its destination, retry, and Result behavior is defined in the [runtime guide](./docs/technical/runtime.md#action-delivery).

_Avoid:_ shipping, dispatch, or processing when referring to this stage.

### Retry Attempt

One complete pass through either Trigger Processing or Action Delivery.

### Ambiguous Delivery

An Action Delivery outcome where the destination may have committed the operation even though Bridgekit did not receive a conclusive response. A safe retry requires a stable idempotency key.

### Idempotency Key

A stable identifier that allows an operation to be repeated without creating duplicate effects.

_Avoid:_ logging token, Core key.

### Mock Outbound Mode

A test and local-development mode in which target interaction is simulated. Its exact boundary is defined in the [runtime guide](./docs/technical/runtime.md#offline-outbound-mode).

### Bree Worker

An isolated worker-execution boundary for asynchronous Bridgekit work. Scheduling and failure behavior are defined in the [runtime guide](./docs/technical/runtime.md#worker-lifecycle).

### Data Retention and Cleanup

The age policy governing how long authoritative Trigger history remains available. The maintenance contract is defined in the [runtime guide](./docs/technical/runtime.md#cleanup).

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

The identity-ledger boundary used by Adapters and mapping persistence. Its Current interface and failure categories belong in the [technical architecture](./docs/technical/architecture.md).

## Planned Reconciliation Concepts

### Polling Driver

**Status: Planned.** A system-specific reader that fetches an external-system snapshot for polling. A Polling Driver is separate from an Action Delivery Driver and has no Current worker.

### Poll Mapper

**Status: Planned.** A mapper that converts one polled external record into the canonical polling representation used by reconciliation.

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
